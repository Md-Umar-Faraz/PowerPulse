# PowerPulse ML Methodology & Evaluation

PowerPulse predicts household electricity consumption (`kWh`) over the next 24 consecutive hours (`1h` through `24h`) using **24 direct horizon-specific regressors** per model family trained on hourly aggregated measurements from the UCI Individual Household Electric Power Consumption dataset.

---

## 1. Dataset & Preprocessing (`ml/preprocessing.py`)

- **Raw Source:** `2,075,259` minute-resolution measurements from a household in Sceaux, France (December 2006 to November 2010).
- **Timestamp Integrity:** Raw `Date` (`DD/MM/YYYY`) and `Time` (`HH:MM:SS`) strings are parsed into naive datetimes without timezone conversion, preserving original dataset local clock alignment across PostgreSQL (`TIMESTAMP WITHOUT TIME ZONE`), ML scripts, and UI displays.
- **Energy Aggregation Formula:** Minute-level `Global_active_power` (`kW`) is resampled into 1-hour bins (`1h`):

$$
\text{Energy (kWh)} = \frac{\sum_{m \in \text{valid}} \text{Global\_active\_power}_m}{60.0}
$$

- **Coverage Quality Gate (`COVERAGE_THRESHOLD = 0.90`):**
  - Each hour expects `60` minute readings. An interval is marked `is_valid = True` only when `valid_minutes >= 54` (`coverage_pct >= 90%`).
  - Intervals below `90%` coverage are retained in the time grid with `is_valid = False` and `energy_kwh = NaN` (never forward-filled or imputed across outages) so lag/rolling feature construction explicitly rejects corrupted windows.
- **Processed Hourly Dataset (`data/processed/hourly_energy.csv`):**
  - **Total hourly intervals:** `34,589` (`2006-12-16 17:00:00` to `2010-11-26 21:00:00`)
  - **Valid intervals (`>= 90%` coverage):** `34,143`
  - **Invalid intervals (`< 90%` coverage):** `446`

---

## 2. Chronological Train / Validation / Test Split (`data/processed/split_metadata.json`)

To eliminate future data leakage, data is partitioned strictly chronologically (`70% / 15% / 15%`):

| Split | Ratio | Time Window | Hourly Rows |
|---|---|---|---:|
| **Train** | `70%` | `2006-12-16 17:00:00` – `2009-09-20 12:00:00` | `24,212` |
| **Validation** | `15%` | `2009-09-20 13:00:00` – `2010-04-24 16:00:00` | `5,188` |
| **Test** | `15%` | `2010-04-24 17:00:00` – `2010-11-26 21:00:00` | `5,189` |
| **Total** | `100%` | `2006-12-16 17:00:00` – `2010-11-26 21:00:00` | `34,589` |

*(Per-horizon supervised sample counts vary slightly by horizon due to valid target/history alignment requirements; for horizon `1h`, aligned samples are `22,217` train / `4,764` val / `4,642` test.)*

---

## 3. Feature Engineering & Online Parity (`ml/feature_engineering.py` & `backend/app/ml/feature_builder.py`)

For a forecast origin $T$ (the last completed observed hour), each horizon model $h \in \{1, \dots, 24\}$ predicting target hour $T + h$ receives an ordered **19-feature vector** (`8` historical base features + `11` target-hour calendar features).

### Contiguous 168-Hour History Guard
Both offline training and live backend inference reindex history onto an explicit `pd.date_range(T - 167h, T, freq="h")` grid (`168` consecutive hours `[T - 167h .. T]` inclusive). If **any** hour in that window is missing or `energy_kwh` is `NULL`/`NaN`, `InsufficientHistoryError` (`HTTP 422`) is raised rather than silently shifting lags across gaps.

### The 19 Features per Horizon (`{h}h`)

| Group | Feature Name | Definition |
|---|---|---|
| **Autoregressive Lags (4)** | `lag_1h`, `lag_24h`, `lag_48h`, `lag_168h` | Observed energy at $T$, $T-23\text{h}$, $T-47\text{h}$, and $T-167\text{h}$ (matching 1h, 24h, 48h, and 168h prior to target $T+1$) |
| **Rolling Statistics (4)** | `rolling_mean_24h`, `rolling_mean_168h`, `rolling_std_24h`, `rolling_std_168h` | Sample mean and sample std (`ddof=1`) over `[T - 23h .. T]` (`24` obs) and `[T - 167h .. T]` (`168` obs) |
| **Discrete Calendar (5)** | `hour_{h}h`, `day_of_week_{h}h`, `day_of_month_{h}h`, `month_{h}h`, `is_weekend_{h}h` | Calendar attributes evaluated at target timestamp $T + h$ (`is_weekend = 1` for Sat/Sun) |
| **Cyclical Encodings (6)** | `hour_sin_{h}h`, `hour_cos_{h}h`, `dow_sin_{h}h`, `dow_cos_{h}h`, `month_sin_{h}h`, `month_cos_{h}h` | Periodic $\sin/\cos$ projections over periods $24$, $7$, and $12$ for target timestamp $T + h$ |

Feature parity between `ml/feature_engineering.py` (generating `data/processed/hourly_features.csv`) and `backend/app/ml/feature_builder.py` (PostgreSQL inference) is continuously verified by `backend/tests/test_feature_parity.py`.

---

## 4. 24-Horizon Direct Forecasting Design

PowerPulse trains **24 independent single-target regression models per model family** (`1h`, `2h`, ..., `24h` = `48` `.joblib` binaries total), rather than recursively feeding predicted values back into a single 1-step model:

- **Eliminates recursive error compounding** across the 24-hour horizon.
- Allows each horizon model $h$ to weight lag/rolling features alongside target-hour calendar features (`T + h`).
- **Runtime Safety Guards (`backend/app/services/forecast_service.py`):**
  1. Verifies runtime DataFrame column order exactly matches `entry.metadata["feature_names"]`.
  2. Rejects non-finite (`NaN`, `+inf`, `-inf` via `math.isfinite()`) or negative (`< 0.0`) predictions with `ModelArtifactError` (`HTTP 503`).
  3. Persists the `ForecastRun` header and all 24 `ForecastPoint` rows atomically in one database transaction.

### Trained Model Configurations (`ml/models/*_meta.json`)

| Family | Sklearn Estimator | Key Hyperparameters | Models & Disk Footprint | Loading Strategy |
|---|---|---|---|---|
| **GradientBoosting** | `GradientBoostingRegressor` | `n_estimators=100`, `max_depth=5`, `learning_rate=0.1`, `min_samples_split=5`, `min_samples_leaf=2` | 24 files (`~9.8 MB` total) | Preloaded at startup |
| **RandomForest** | `RandomForestRegressor` | `n_estimators=100`, `max_depth=15`, `min_samples_split=5`, `min_samples_leaf=2` | 24 files (`~769.5 MB` total) | Bounded LRU cache (`RF_CACHE_MAX_SIZE=3`) |

---

## 5. Model Evaluation & Baseline Comparison

Metrics are verified from `data/processed/evaluation_report.json`, `data/processed/model_comparison.csv`, and `data/processed/baseline_results.csv`.

### Baseline Definition (`ml/baseline.py`)
`SeasonalNaive` predicts energy for target hour $T + h$ using the observed consumption at the **same hour of the previous day** ($T + h - 24$). Across all 24 horizons, `SeasonalNaive` achieves:
- **Validation Mean:** MAE `0.6638 kWh`, RMSE `0.9552 kWh`
- **Test Mean:** MAE `0.5107 kWh` (horizon range `0.5096`–`0.5130 kWh`), RMSE `0.7601 kWh`

### Overall Summary Comparison (Across 24 Horizons)

| Model | Val MAE | Val RMSE | Test MAE | Test RMSE | Peak Test MAE (`17:00–21:00`) | Peak Test RMSE | MAE Gain vs Baseline | RMSE Gain vs Baseline | Selection Status |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| **SeasonalNaive** | 0.6638 | 0.9552 | 0.5107 | 0.7601 | — | — | — | — | Baseline |
| **RandomForest** | 0.4920 | 0.6789 | 0.4219 | 0.5822 | 0.4196 | 0.5679 | +17.4% | +23.4% | Alternative |
| **GradientBoosting** | **0.4866** | **0.6635** | **0.4144** | **0.5718** | **0.4113** | **0.5589** | **+18.8%** | **+24.8%** | **Selected** |

*Selection criterion (`evaluation_report.json`): **Lowest overall validation MAE** (`GradientBoosting` `0.4866` < `RandomForest` `0.4920`).*

### Sample Per-Horizon Test Metrics (`model_comparison.csv`)

| Horizon | GradientBoosting Test MAE | RandomForest Test MAE | SeasonalNaive Test MAE | GB MAE Gain | RF MAE Gain |
|---|---:|---:|---:|---:|---:|
| `1h` | `0.3279` | `0.3307` | `0.5130` | `+36.1%` | `+35.5%` |
| `6h` | `0.4160` | `0.4209` | `0.5113` | `+18.6%` | `+17.7%` |
| `12h` | `0.4161` | `0.4257` | `0.5101` | `+18.4%` | `+16.5%` |
| `24h` | `0.4174` | `0.4258` | `0.5097` | `+18.1%` | `+16.5%` |

*(Evaluation summaries and all 48 horizon rows are seeded into PostgreSQL and visualized interactively in the frontend `Model Performance` view.)*

---

## 6. Local Full-Model vs. Hosted `GradientBoosting`-Only Profile

- **24-Horizon Architecture in Both Modes:** Every forecast execution invokes 24 independent horizon regressors (`1h`–`24h`) aligned on the same 19-feature schema and contiguous 168-hour history guard.
- **Why Hosted Production Uses `GradientBoosting` Only:** On disk, the `24` `GradientBoosting` models total `~9.8 MB`, whereas the `24` `RandomForest` models total `~769.5 MB` (reaching `~383 MiB` RSS during 24-horizon inference in isolation alongside Python/FastAPI overhead). Deploying `ENABLED_FORECAST_MODELS=GradientBoosting` keeps runtime memory well below Render Free's `512 MB` RAM limit (`~283 MiB` measured RSS) while serving the higher-accuracy selected model (`0.4144` vs `0.4219` Test MAE).
- **Why Local Mode Keeps Both Model Families:** Local Docker Compose and host Python setups retain all `48` binaries (`24` GB preloaded + `24` RF via bounded `RF_CACHE_MAX_SIZE=3` LRU cache) so side-by-side live inference, parity verification, and model comparison remain reproducible.
- **Why Both Evaluation Comparisons Are Retained in Hosted Mode:** `ModelRegistry.validate_all_artifacts()` still verifies all `48` `*_meta.json` files (`gb-only` release `ml-models-gb-v1` includes all `48` metadata files), and PostgreSQL `evaluation_summaries` + `model_evaluations` retain all `48` benchmark rows so `/models` and `/api/v1/models/evaluations` continue presenting the full `GradientBoosting` vs. `RandomForest` vs. `SeasonalNaive` comparison.

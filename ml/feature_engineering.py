#!/usr/bin/env python3
"""
Feature engineering for hourly electricity consumption forecasting.
Creates time-series features with PROPER alignment for multi-horizon forecasting.

ALIGNMENT SPECIFICATION:
- Row index T = forecast origin (energy_kwh = consumption during hour T, known at T+1)
- Targets: energy_kwh at T+1, T+2, ..., T+24 (shift(-1) through shift(-24))
- Calendar features must be HORIZON-SPECIFIC:
  - Horizon h needs calendar features for target hour T+h
- Lag features (same for all horizons, available at forecast origin T):
  - lag_1h = energy_kwh at T (last completed hour)
  - lag_24h = energy_kwh at T-23 (same hour prev day relative to T+1)
  - lag_168h = energy_kwh at T-167 (same hour prev week relative to T+1)
- Rolling features (same for all horizons, available at T):
  - rolling_mean_24h = mean of energy_kwh[T-23:T] (24 completed hours)
"""

import pandas as pd
import numpy as np
from pathlib import Path
import sys


PROCESSED_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_energy.csv"
FEATURES_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_features.csv"


# Base feature columns that are horizon-independent (available at forecast origin T)
BASE_FEATURE_COLS = [
    'lag_1h', 'lag_24h', 'lag_48h', 'lag_168h',
    'rolling_mean_24h', 'rolling_mean_168h', 'rolling_std_24h', 'rolling_std_168h'
]

# Calendar feature names (will be generated per horizon)
CALENDAR_FEATURE_NAMES = [
    'hour', 'day_of_week', 'day_of_month', 'month', 'is_weekend',
    'hour_sin', 'hour_cos', 'dow_sin', 'dow_cos', 'month_sin', 'month_cos'
]


def load_hourly_data(filepath: str) -> pd.DataFrame:
    """Load processed hourly data."""
    print(f"Loading hourly data from {filepath}...")
    df = pd.read_csv(filepath, index_col=0, parse_dates=True)
    df.index.name = 'datetime'
    print(f"  Loaded {len(df):,} hourly records")
    print(f"  Date range: {df.index.min()} to {df.index.max()}")
    return df


def create_base_features(df: pd.DataFrame) -> pd.DataFrame:
    """
    Create base features that are horizon-independent (available at forecast origin T).
    
    These include lag and rolling features computed from energy_kwh up to hour T.
    """
    print("Creating base features (horizon-independent)...")
    
    result = df.copy()
    target_col = 'energy_kwh'
    
    # lag_1h: last completed hour = energy at T (known at forecast time T+1)
    result['lag_1h'] = result[target_col]
    
    # lag_24h: same hour previous day relative to T+1 = energy at T-23
    result['lag_24h'] = result[target_col].shift(23)
    
    # lag_48h: same hour 2 days ago relative to T+1 = energy at T-47
    result['lag_48h'] = result[target_col].shift(47)
    
    # lag_168h: same hour previous week relative to T+1 = energy at T-167
    result['lag_168h'] = result[target_col].shift(167)
    
    # Rolling mean over last 24 completed hours (T down to T-23)
    result['rolling_mean_24h'] = result[target_col].rolling(window=24, min_periods=24).mean()
    
    # Rolling mean over last 168 completed hours (1 week)
    result['rolling_mean_168h'] = result[target_col].rolling(window=168, min_periods=168).mean()
    
    # Rolling std over last 24 completed hours
    result['rolling_std_24h'] = result[target_col].rolling(window=24, min_periods=24).std()
    
    # Rolling std over last 168 completed hours
    result['rolling_std_168h'] = result[target_col].rolling(window=168, min_periods=168).std()
    
    print(f"  Created {len(BASE_FEATURE_COLS)} base features (lag + rolling)")
    return result


def create_calendar_features_for_horizon(df: pd.DataFrame, horizon: int) -> pd.DataFrame:
    """
    Create calendar features for a specific forecast horizon h.
    
    At forecast origin T, horizon h targets hour T+h.
    Calendar features must describe hour T+h.
    """
    result = df.copy()
    
    # Target hour for this horizon = forecast origin + h hours
    target_index = result.index + pd.Timedelta(hours=horizon)
    
    # Hour of day (0-23) for TARGET hour T+h
    result[f'hour_{horizon}h'] = target_index.hour
    
    # Day of week (0=Monday, 6=Sunday) for TARGET hour
    result[f'day_of_week_{horizon}h'] = target_index.day_of_week
    
    # Day of month (1-31) for TARGET hour
    result[f'day_of_month_{horizon}h'] = target_index.day
    
    # Month (1-12) for TARGET hour
    result[f'month_{horizon}h'] = target_index.month
    
    # Weekend indicator for TARGET hour
    result[f'is_weekend_{horizon}h'] = (result[f'day_of_week_{horizon}h'] >= 5).astype(int)
    
    # Cyclical encoding for TARGET hour
    result[f'hour_sin_{horizon}h'] = np.sin(2 * np.pi * result[f'hour_{horizon}h'] / 24)
    result[f'hour_cos_{horizon}h'] = np.cos(2 * np.pi * result[f'hour_{horizon}h'] / 24)
    
    # Cyclical encoding for TARGET day of week
    result[f'dow_sin_{horizon}h'] = np.sin(2 * np.pi * result[f'day_of_week_{horizon}h'] / 7)
    result[f'dow_cos_{horizon}h'] = np.cos(2 * np.pi * result[f'day_of_week_{horizon}h'] / 7)
    
    # Cyclical encoding for TARGET month
    result[f'month_sin_{horizon}h'] = np.sin(2 * np.pi * result[f'month_{horizon}h'] / 12)
    result[f'month_cos_{horizon}h'] = np.cos(2 * np.pi * result[f'month_{horizon}h'] / 12)
    
    return result


def get_calendar_feature_cols(horizon: int) -> list:
    """Get calendar feature column names for a specific horizon."""
    return [f'{name}_{horizon}h' for name in CALENDAR_FEATURE_NAMES]


def get_feature_cols_for_horizon(horizon: int) -> list:
    """Get all feature column names for a specific horizon."""
    return BASE_FEATURE_COLS + get_calendar_feature_cols(horizon)


def create_target_variables(df: pd.DataFrame, target_col: str = 'energy_kwh', max_horizon: int = 24) -> pd.DataFrame:
    """
    Create target variables for multi-horizon forecasting (next 24 hours).
    
    For forecasting at origin T:
    - target_energy_kwh_1h = energy at T+1 = shift(-1)
    - target_energy_kwh_2h = energy at T+2 = shift(-2)
    - ...
    - target_energy_kwh_24h = energy at T+24 = shift(-24)
    """
    print(f"Creating target variables for horizons 1 to {max_horizon}...")
    
    result = df.copy()
    
    for h in range(1, max_horizon + 1):
        result[f'target_energy_kwh_{h}h'] = result[target_col].shift(-h)
    
    # Backward compatibility
    result['target_energy_kwh'] = result['target_energy_kwh_1h']
    
    print(f"  Created target_energy_kwh_1h through target_energy_kwh_{max_horizon}h")
    return result


def validate_features(df: pd.DataFrame) -> dict:
    """Validate that features are correctly aligned and don't leak."""
    print("\nValidating features for alignment and leakage...")
    
    issues = []
    target_col = 'energy_kwh'
    
    if target_col in df.columns:
        # Check base features
        # lag_1h = current energy_kwh
        lag1_check = df['lag_1h'].equals(df[target_col])
        if not lag1_check:
            valid_mask = df[target_col].notna()
            lag1_check = (df.loc[valid_mask, 'lag_1h'] == df.loc[valid_mask, target_col]).all()
        if not lag1_check:
            issues.append("lag_1h should equal current energy_kwh (last completed hour)")
        
        # lag_24h alignment: at T, lag_24h = energy[T-23]
        for ts in df.index[100:200]:
            if pd.notna(df.loc[ts, 'lag_24h']) and pd.notna(df.loc[ts, 'target_energy_kwh']):
                expected = df.loc[ts - pd.Timedelta(hours=23), target_col]
                actual = df.loc[ts, 'lag_24h']
                if pd.notna(expected) and abs(actual - expected) > 1e-9:
                    issues.append(f"lag_24h misaligned at {ts}: expected {expected}, got {actual}")
                    break
        
        # lag_168h alignment: at T, lag_168h = energy[T-167]
        for ts in df.index[100:200]:
            if pd.notna(df.loc[ts, 'lag_168h']) and pd.notna(df.loc[ts, 'target_energy_kwh']):
                expected = df.loc[ts - pd.Timedelta(hours=167), target_col]
                actual = df.loc[ts, 'lag_168h']
                if pd.notna(expected) and abs(actual - expected) > 1e-9:
                    issues.append(f"lag_168h misaligned at {ts}: expected {expected}, got {actual}")
                    break
        
        # Rolling features leakage check
        rolling_cols = ['rolling_mean_24h', 'rolling_mean_168h', 'rolling_std_24h', 'rolling_std_168h']
        for col in rolling_cols:
            if col in df.columns:
                sample_match = (df[col] == df[target_col]).sum()
                if sample_match > len(df) * 0.01:
                    issues.append(f"{col} has {sample_match} exact matches with current energy_kwh")
        
        # Verify rolling_mean_24h computation
        for ts in df.index[100:110]:
            if pd.notna(df.loc[ts, 'rolling_mean_24h']):
                window = df.loc[ts - pd.Timedelta(hours=23):ts, target_col]
                expected = window.mean()
                actual = df.loc[ts, 'rolling_mean_24h']
                if pd.notna(expected) and abs(expected - actual) > 1e-9:
                    issues.append(f"rolling_mean_24h at {ts} = {actual}, expected {expected}")
                    break
        
        # Target variables alignment
        for h in range(1, 25):
            col = f'target_energy_kwh_{h}h'
            if col in df.columns:
                target_shifted = df[col].shift(h)
                common = target_shifted.dropna().index.intersection(df[target_col].dropna().index)
                if len(common) > 0:
                    matches = (target_shifted.loc[common] == df.loc[common, target_col]).all()
                    if not matches:
                        issues.append(f"{col} not correctly aligned to t+{h}")
                        break
        
        # Calendar features alignment for each horizon
        for h in range(1, 25):
            cal_cols = get_calendar_feature_cols(h)
            if all(c in df.columns for c in cal_cols):
                for ts in df.index[:200]:
                    row = df.loc[ts]
                    if pd.notna(row[f'target_energy_kwh_{h}h']):
                        target_ts = ts + pd.Timedelta(hours=h)
                        if row[f'hour_{h}h'] != target_ts.hour:
                            issues.append(f"Calendar 'hour_{h}h' at {ts} is {row[f'hour_{h}h']}, target hour is {target_ts.hour}")
                            break
                        if row[f'day_of_week_{h}h'] != target_ts.day_of_week:
                            issues.append(f"Calendar 'day_of_week_{h}h' misaligned at {ts}")
                            break
                        if row[f'month_{h}h'] != target_ts.month:
                            issues.append(f"Calendar 'month_{h}h' misaligned at {ts}")
                            break
    
    # Check for NaN in features
    all_feature_cols = BASE_FEATURE_COLS + [c for c in df.columns if any(c.startswith(f'{name}_') for name in CALENDAR_FEATURE_NAMES)]
    nan_counts = df[all_feature_cols].isna().sum()
    print("  NaN counts in features (expected at boundaries):")
    for col, count in nan_counts[nan_counts > 0].items():
        print(f"    {col}: {count:,}")
    
    if issues:
        print("  ISSUES FOUND:")
        for issue in issues:
            print(f"    - {issue}")
    else:
        print("  All alignment checks passed")
    
    return {'issues': issues, 'feature_nan_counts': nan_counts.to_dict()}


def save_features(df: pd.DataFrame, filepath: Path):
    """Save features to CSV."""
    print(f"\nSaving features to {filepath}...")
    filepath.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(filepath)
    print(f"  Saved {len(df):,} records with {len(df.columns)} columns")


def main():
    print("=" * 70)
    print("POWERPULSE FEATURE ENGINEERING (MULTI-HORIZON ALIGNED)")
    print("=" * 70)
    
    # 1. Load hourly data
    df = load_hourly_data(PROCESSED_DATA_PATH)
    
    # 2. Create base features (horizon-independent)
    df = create_base_features(df)
    
    # 3. Create calendar features for each horizon (1-24)
    print("Creating calendar features for all 24 horizons...")
    for h in range(1, 25):
        df = create_calendar_features_for_horizon(df, h)
        if h % 6 == 0:
            print(f"  Completed horizons 1-{h}")
    
    # 4. Create target variables
    df = create_target_variables(df, max_horizon=24)
    
    # 5. Validate features
    validation_results = validate_features(df)
    
    # 6. Save features
    save_features(df, FEATURES_DATA_PATH)
    
    print("\n" + "=" * 70)
    print("FEATURE ENGINEERING COMPLETE")
    print("=" * 70)
    
    return df, validation_results


if __name__ == "__main__":
    main()
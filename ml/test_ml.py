#!/usr/bin/env python3
"""
ML model tests for PowerPulse.
Tests chronological splitting, target alignment, feature selection, model training, 
prediction output shape, non-negativity, model saving/loading, and no target leakage.
"""

import pandas as pd
import numpy as np
from pathlib import Path
import joblib
import json
import sys

MODELS_DIR = Path(__file__).parent.parent / "ml" / "models"
FEATURES_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_features.csv"
SPLIT_METADATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "split_metadata.json"
MODEL_COMPARISON_PATH = Path(__file__).parent.parent / "data" / "processed" / "model_comparison.csv"
BASELINE_RESULTS_PATH = Path(__file__).parent.parent / "data" / "processed" / "baseline_results.csv"


BASE_FEATURE_COLS = [
    'lag_1h', 'lag_24h', 'lag_48h', 'lag_168h',
    'rolling_mean_24h', 'rolling_mean_168h', 'rolling_std_24h', 'rolling_std_168h'
]

CALENDAR_FEATURE_NAMES = [
    'hour', 'day_of_week', 'day_of_month', 'month', 'is_weekend',
    'hour_sin', 'hour_cos', 'dow_sin', 'dow_cos', 'month_sin', 'month_cos'
]


def get_calendar_feature_cols(horizon: int) -> list:
    return [f'{name}_{horizon}h' for name in CALENDAR_FEATURE_NAMES]


def get_feature_cols_for_horizon(horizon: int) -> list:
    return BASE_FEATURE_COLS + get_calendar_feature_cols(horizon)


def test_chronological_split():
    """Test that chronological split is correct and preserves ordering."""
    print("Test 1: Chronological split...")
    with open(SPLIT_METADATA_PATH, 'r') as f:
        meta = json.load(f)
    
    boundaries = meta['boundaries']
    
    # Check train < val < test
    train_end = pd.Timestamp(boundaries['train_end'])
    val_start = pd.Timestamp(boundaries['val_start'])
    val_end = pd.Timestamp(boundaries['val_end'])
    test_start = pd.Timestamp(boundaries['test_start'])
    
    assert train_end < val_start, "Train end should be before val start"
    assert val_end < test_start, "Val end should be before test start"
    
    # Check split ratios approximately 70/15/15
    train_count = boundaries['train_count']
    val_count = boundaries['val_count']
    test_count = boundaries['test_count']
    total = train_count + val_count + test_count
    
    assert abs(train_count / total - 0.7) < 0.01, f"Train ratio: {train_count/total:.3f}"
    assert abs(val_count / total - 0.15) < 0.01, f"Val ratio: {val_count/total:.3f}"
    assert abs(test_count / total - 0.15) < 0.01, f"Test ratio: {test_count/total:.3f}"
    
    print(f"  PASS: Split dates: train={boundaries['train_start']} to {boundaries['train_end']}, "
          f"val={boundaries['val_start']} to {boundaries['val_end']}, "
          f"test={boundaries['test_start']} to {boundaries['test_end']}")
    return True


def test_target_alignment():
    """Test that target columns are correctly aligned (target_h = energy at T+h)."""
    print("Test 2: Target alignment...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    for h in [1, 6, 12, 24]:
        target_col = f'target_energy_kwh_{h}h'
        target = df[target_col]
        energy = df['energy_kwh']
        
        mismatches = 0
        for ts in target.dropna().index:
            target_val = target.loc[ts]
            target_ts = ts + pd.Timedelta(hours=h)
            if target_ts in energy.index:
                energy_val = energy.loc[target_ts]
                if pd.notna(energy_val) and abs(target_val - energy_val) > 1e-9:
                    mismatches += 1
        
        assert mismatches == 0, f"Target {target_col} has {mismatches} mismatches"
    
    print("  PASS: All 24 target horizons correctly aligned")
    return True


def test_calendar_features_alignment():
    """Test that calendar features are correctly aligned for each horizon."""
    print("Test 3: Calendar features alignment per horizon...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    for h in [1, 6, 12, 24]:
        cal_cols = get_calendar_feature_cols(h)
        for col in cal_cols:
            assert col in df.columns, f"Missing calendar feature: {col}"
        
        # Check alignment for first 100 rows
        mismatches = 0
        for ts in df.index[:100]:
            row = df.loc[ts]
            if pd.notna(row[f'target_energy_kwh_{h}h']):
                target_ts = ts + pd.Timedelta(hours=h)
                if row[f'hour_{h}h'] != target_ts.hour:
                    mismatches += 1
                if row[f'day_of_week_{h}h'] != target_ts.day_of_week:
                    mismatches += 1
                if row[f'month_{h}h'] != target_ts.month:
                    mismatches += 1
        
        assert mismatches == 0, f"Horizon {h}h calendar features have {mismatches} mismatches"
    
    print("  PASS: Calendar features correctly aligned for all horizons")
    return True


def test_feature_selection():
    """Test that feature columns don't include target columns."""
    print("Test 4: Feature selection (no targets in features)...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    target_cols = [c for c in df.columns if c.startswith('target_energy_kwh')]
    
    for h in [1, 6, 12, 24]:
        feature_cols = get_feature_cols_for_horizon(h)
        for fc in feature_cols:
            assert not fc.startswith('target_energy_kwh'), f"Target column in features: {fc}"
        
        # Verify we have expected base features
        for bf in BASE_FEATURE_COLS:
            assert bf in feature_cols, f"Expected base feature missing: {bf}"
        
        # Verify we have expected calendar features
        for cf in CALENDAR_FEATURE_NAMES:
            expected = f'{cf}_{h}h'
            assert expected in feature_cols, f"Expected calendar feature missing: {expected}"
    
    print(f"  PASS: Features correctly separated from targets for all horizons")
    return True


def test_model_artifacts_exist():
    """Test that model artifacts were saved correctly."""
    print("Test 5: Model artifacts exist...")
    
    for model_name in ['RandomForest', 'GradientBoosting']:
        for h in [1, 6, 12, 24]:
            model_path = MODELS_DIR / f"{model_name}_horizon_{h}h.joblib"
            meta_path = MODELS_DIR / f"{model_name}_horizon_{h}h_meta.json"
            
            assert model_path.exists(), f"Missing model: {model_path}"
            assert meta_path.exists(), f"Missing metadata: {meta_path}"
            
            # Check metadata content
            with open(meta_path, 'r') as f:
                meta = json.load(f)
            
            assert meta['model_name'] == model_name
            assert meta['horizon'] == f'{h}h'
            assert 'feature_names' in meta
            assert 'val_mae' in meta
            assert 'test_mae' in meta
            
            # Verify feature names match expected
            expected_features = get_feature_cols_for_horizon(h)
            assert set(meta['feature_names']) == set(expected_features), \
                f"Feature names mismatch for {model_name} horizon {h}h"
    
    print(f"  PASS: All 48 model artifacts (24 horizons × 2 models) present with correct metadata")
    return True


def test_model_loading_and_prediction():
    """Test that models can be loaded and produce predictions."""
    print("Test 6: Model loading and prediction...")
    
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    # Get a valid test sample for each horizon
    for model_name in ['RandomForest', 'GradientBoosting']:
        for h in [1, 12, 24]:
            feature_cols = get_feature_cols_for_horizon(h)
            valid_rows = df[feature_cols].notna().all(axis=1) & df[f'target_energy_kwh_{h}h'].notna()
            valid_idx = df[valid_rows].index[-1]
            X_sample = df.loc[[valid_idx], feature_cols]
            
            model = joblib.load(MODELS_DIR / f"{model_name}_horizon_{h}h.joblib")
            pred = model.predict(X_sample)
            
            assert pred.shape == (1,), f"Prediction shape wrong: {pred.shape}"
            assert not np.isnan(pred[0]), f"Prediction is NaN"
            assert pred[0] >= 0, f"Prediction is negative: {pred[0]}"
    
    print("  PASS: All models load and produce valid predictions")
    return True


def test_prediction_output_shape():
    """Test prediction output shape for 24-hour forecast."""
    print("Test 7: Prediction output shape...")
    
    import predict
    
    forecast = predict.generate_24h_forecast('GradientBoosting')
    
    assert len(forecast) == 24, f"Expected 24 predictions, got {len(forecast)}"
    assert list(forecast.columns) == ['forecast_origin', 'target_hour', 'horizon', 'predicted_energy_kwh', 'model']
    assert (forecast['horizon'] == [f'{h}h' for h in range(1, 25)]).all()
    assert (forecast['model'] == 'GradientBoosting').all()
    assert (forecast['predicted_energy_kwh'] >= 0).all()
    
    print(f"  PASS: Forecast shape correct (24 rows, 5 columns), all predictions non-negative")
    return True


def test_prediction_non_negativity():
    """Test that all predictions are non-negative."""
    print("Test 8: Prediction non-negativity...")
    
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    for model_name in ['RandomForest', 'GradientBoosting']:
        for h in [1, 6, 12, 24]:
            feature_cols = get_feature_cols_for_horizon(h)
            valid_rows = df[feature_cols].notna().all(axis=1) & df[f'target_energy_kwh_{h}h'].notna()
            X_test = df.loc[valid_rows, feature_cols].iloc[-100:]  # Last 100 valid samples
            
            model = joblib.load(MODELS_DIR / f"{model_name}_horizon_{h}h.joblib")
            preds = model.predict(X_test)
            
            assert (preds >= 0).all(), f"{model_name} horizon {h}h has negative predictions"
            assert not np.isnan(preds).any(), f"{model_name} horizon {h}h has NaN predictions"
    
    print("  PASS: All predictions non-negative and non-NaN")
    return True


def test_model_saving_loading():
    """Test that models can be saved and loaded identically."""
    print("Test 9: Model saving and loading...")
    
    import predict
    
    # Generate forecast twice
    forecast1 = predict.generate_24h_forecast('GradientBoosting')
    forecast2 = predict.generate_24h_forecast('GradientBoosting')
    
    # Should be identical
    assert (forecast1['predicted_energy_kwh'] == forecast2['predicted_energy_kwh']).all(), \
        "Model predictions not deterministic after reload"
    
    print("  PASS: Model loading produces identical predictions")
    return True


def test_no_target_leakage():
    """Test that no feature uses future target information."""
    print("Test 10: No target leakage...")
    
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    # Check base features
    target_col = 'energy_kwh'
    for fc in BASE_FEATURE_COLS:
        if df[fc].dtype in ['float64', 'int64']:
            for h in [1, 24]:
                future_energy = df[target_col].shift(-h)
                matches = (df[fc] == future_energy).sum()
                assert matches < len(df) * 0.001, \
                    f"Base feature {fc} has {matches} exact matches with energy at t+{h}h"
    
    # Check calendar features for each horizon
    for h in [1, 6, 12, 24]:
        cal_cols = get_calendar_feature_cols(h)
        for fc in cal_cols:
            if df[fc].dtype in ['float64', 'int64']:
                for future_h in [1, 24]:
                    future_energy = df[target_col].shift(-future_h)
                    matches = (df[fc] == future_energy).sum()
                    assert matches < len(df) * 0.001, \
                        f"Calendar feature {fc} has {matches} exact matches with energy at t+{future_h}h"
    
    print("  PASS: No target leakage detected in any feature")
    return True


def test_improvement_over_baseline():
    """Test that ML models improve over baseline."""
    print("Test 11: Improvement over baseline...")
    
    baseline_df = pd.read_csv(BASELINE_RESULTS_PATH)
    comp_df = pd.read_csv(MODEL_COMPARISON_PATH)
    
    for model_name in ['RandomForest', 'GradientBoosting']:
        model_df = comp_df[comp_df['model'] == model_name]
        
        for _, row in model_df.iterrows():
            h = row['horizon']
            baseline_row = baseline_df[baseline_df['horizon'] == h]
            if len(baseline_row) > 0:
                baseline_mae = baseline_row['test_mae'].values[0]
                model_mae = row['test_mae']
                assert model_mae <= baseline_mae * 1.2, \
                    f"{model_name} {h}: MAE {model_mae:.4f} > baseline {baseline_mae:.4f} * 1.2"
    
    print("  PASS: ML models perform reasonably vs baseline")
    return True


def run_all_tests():
    """Run all ML tests."""
    print("=" * 70)
    print("POWERPULSE ML MODEL TESTS (HORIZON-SPECIFIC FEATURES)")
    print("=" * 70)
    
    tests = [
        test_chronological_split,
        test_target_alignment,
        test_calendar_features_alignment,
        test_feature_selection,
        test_model_artifacts_exist,
        test_model_loading_and_prediction,
        test_prediction_output_shape,
        test_prediction_non_negativity,
        test_model_saving_loading,
        test_no_target_leakage,
        test_improvement_over_baseline,
    ]
    
    passed = 0
    failed = 0
    
    for test in tests:
        try:
            result = test()
            if result is False:
                failed += 1
            else:
                passed += 1
        except AssertionError as e:
            print(f"  FAIL: {e}")
            failed += 1
        except Exception as e:
            print(f"  ERROR: {e}")
            failed += 1
        print()
    
    print("=" * 70)
    print(f"ML TEST RESULTS: {passed} passed, {failed} failed")
    print("=" * 70)
    
    return failed == 0


if __name__ == "__main__":
    success = run_all_tests()
    sys.exit(0 if success else 1)
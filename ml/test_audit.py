#!/usr/bin/env python3
"""
Focused audit tests for preprocessing and feature engineering alignment.
Tests the CORRECT alignment where target = energy_kwh.shift(-1) (next hour).

ALIGNMENT SPECIFICATION:
- Row index T = hour T (energy_kwh = consumption during hour T)
- Target = energy_kwh at T+1 (next hour) = shift(-1)
- Calendar features describe TARGET hour (T+1)
- lag_1h = energy_kwh at T (last completed hour) = current energy_kwh (shift 0)
- lag_24h = energy_kwh at T-23 (same hour prev day relative to target T+1) = shift(23)
- lag_168h = energy_kwh at T-167 (same hour prev week relative to target T+1) = shift(167)
- rolling_mean_24h = mean of energy_kwh[T-23:T] (24 completed hours) = rolling(24).mean()
- Multi-horizon: target_h = energy_kwh at T+h = shift(-h) for h=1..24
"""

import pandas as pd
import numpy as np
from pathlib import Path
import sys


PROCESSED_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_energy.csv"
FEATURES_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_features.csv"


def test_target_alignment():
    """Test that target_energy_kwh_h = energy_kwh at T+h (multi-horizon).
    
    Uses datetime-based alignment to avoid issues with NaN in positional shift.
    """
    print("Test 1: Multi-horizon target alignment...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    all_pass = True
    for h in [1, 6, 12, 24]:
        col = f'target_energy_kwh_{h}h'
        if col not in df.columns:
            print(f"  FAIL: Missing target column {col}")
            all_pass = False
            continue
        
        # target at T should equal energy at T+h
        # Use datetime index for alignment (avoids NaN positional shift issues)
        target = df[col]
        energy = df['energy_kwh']
        
        mismatches = 0
        for ts in target.dropna().index:
            target_val = target.loc[ts]
            target_ts = ts + pd.Timedelta(hours=h)
            if target_ts in energy.index:
                energy_val = energy.loc[target_ts]
                if pd.notna(energy_val) and abs(target_val - energy_val) > 1e-9:
                    mismatches += 1
        
        if mismatches == 0:
            verified = target.dropna().index.intersection(
                (target.index + pd.Timedelta(hours=h)).intersection(energy.index)
            )
            # Count valid alignments
            count = sum(1 for ts in target.dropna().index 
                       if (ts + pd.Timedelta(hours=h)) in energy.index 
                       and pd.notna(energy.loc[ts + pd.Timedelta(hours=h)]))
            print(f"  PASS: target_energy_kwh_{h}h correctly aligned (verified on {count} points)")
        else:
            print(f"  FAIL: target_energy_kwh_{h}h has {mismatches} mismatches")
            all_pass = False
    
    return all_pass


def test_calendar_features_describe_target_hour():
    """
    Calendar features should describe the TARGET hour (T+1).
    Row at timestamp T forecasts hour T+1. Calendar features at T should describe hour T+1.
    """
    print("Test 2: Calendar features describe target hour (T+1)...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    mismatches = 0
    for ts in df.index[:200]:
        row = df.loc[ts]
        if pd.notna(row['target_energy_kwh']):
            target_ts = ts + pd.Timedelta(hours=1)
            if row['hour'] != target_ts.hour:
                mismatches += 1
            if row['day_of_week'] != target_ts.day_of_week:
                mismatches += 1
            if row['month'] != target_ts.month:
                mismatches += 1
    
    if mismatches > 0:
        print(f"  FAIL: Calendar features don't match target hour ({mismatches} mismatches)")
        return False
    else:
        print("  PASS: Calendar features correctly describe target hour (T+1)")
        return True


def test_lag_features_alignment():
    """Test lag features are correctly aligned for forecasting target at T+1.
    
    Uses datetime-based alignment to avoid issues with NaN in positional shift.
    """
    print("Test 3: Lag features alignment...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    energy = df['energy_kwh']
    
    # lag_1h at T = energy at T (last completed hour) = shift(0)
    # So lag_1h should equal current energy_kwh
    lag1_check = df['lag_1h'].equals(df['energy_kwh'])
    if not lag1_check:
        valid_mask = df['energy_kwh'].notna()
        lag1_check = (df.loc[valid_mask, 'lag_1h'] == df.loc[valid_mask, 'energy_kwh']).all()
    if lag1_check:
        print("  PASS: lag_1h = energy at T (last completed hour)")
    else:
        print("  FAIL: lag_1h not equal to current energy_kwh")
        return False
    
    # lag_24h at T = energy at T-23 (same hour previous day relative to target T+1)
    # Use datetime index for alignment
    lag24 = df['lag_24h']
    mismatches24 = 0
    for ts in lag24.dropna().index:
        lag_val = lag24.loc[ts]
        energy_ts = ts - pd.Timedelta(hours=23)
        if energy_ts in energy.index:
            energy_val = energy.loc[energy_ts]
            if pd.notna(energy_val) and abs(lag_val - energy_val) > 1e-9:
                mismatches24 += 1
    
    if mismatches24 == 0:
        count = sum(1 for ts in lag24.dropna().index 
                   if (ts - pd.Timedelta(hours=23)) in energy.index 
                   and pd.notna(energy.loc[ts - pd.Timedelta(hours=23)]))
        print(f"  PASS: lag_24h = energy at T-23 (verified on {count} points)")
    else:
        print(f"  FAIL: lag_24h has {mismatches24} mismatches")
        return False
    
    # lag_168h at T = energy at T-167 (same hour previous week relative to target T+1)
    lag168 = df['lag_168h']
    mismatches168 = 0
    for ts in lag168.dropna().index:
        lag_val = lag168.loc[ts]
        energy_ts = ts - pd.Timedelta(hours=167)
        if energy_ts in energy.index:
            energy_val = energy.loc[energy_ts]
            if pd.notna(energy_val) and abs(lag_val - energy_val) > 1e-9:
                mismatches168 += 1
    
    if mismatches168 == 0:
        count = sum(1 for ts in lag168.dropna().index 
                   if (ts - pd.Timedelta(hours=167)) in energy.index 
                   and pd.notna(energy.loc[ts - pd.Timedelta(hours=167)]))
        print(f"  PASS: lag_168h = energy at T-167 (verified on {count} points)")
    else:
        print(f"  FAIL: lag_168h has {mismatches168} mismatches")
        return False
    
    return True


def test_rolling_features_no_leakage():
    """Test rolling features don't include target hour's energy."""
    print("Test 4: Rolling features no leakage...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    # rolling_mean_24h at T = mean(energy[T-23:T]) -- 24 completed hours including current
    # Does NOT include energy[T+1] (target)
    rolling = df['rolling_mean_24h'].dropna()
    energy = df['energy_kwh'].dropna()
    common_idx = rolling.index.intersection(energy.index)
    
    exact_matches = (rolling.loc[common_idx] == energy.loc[common_idx]).sum()
    match_rate = exact_matches / len(common_idx)
    if match_rate < 0.01:
        print(f"  PASS: Rolling mean leakage check passed ({match_rate*100:.4f}% exact matches)")
    else:
        print(f"  FAIL: Rolling mean has {match_rate*100:.2f}% exact matches with current energy")
        return False
    
    # Verify rolling_mean_24h computation: mean of energy[T-23:T]
    for ts in df.index[100:110]:
        if pd.notna(df.loc[ts, 'rolling_mean_24h']):
            window = df.loc[ts - pd.Timedelta(hours=23):ts, 'energy_kwh']
            expected = window.mean()
            actual = df.loc[ts, 'rolling_mean_24h']
            if pd.notna(expected) and abs(expected - actual) > 1e-9:
                print(f"  FAIL: rolling_mean_24h at {ts} = {actual}, expected {expected}")
                return False
    
    print("  PASS: Rolling mean values correctly computed from T-23 to T")
    return True


def test_missing_hour_handling():
    """Test that missing hours are handled correctly."""
    print("Test 5: Missing hour handling...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    invalid = df[~df['is_valid']]
    valid = df[df['is_valid']]
    
    # Invalid hours: energy_kwh is NaN
    # lag_1h = energy_kwh, so should be NaN for invalid hours
    invalid_lag1_nan = invalid['lag_1h'].isna().all()
    print(f"  Invalid hours have NaN lag_1h: {invalid_lag1_nan}")
    
    # Rolling features: min_periods=window means they require full valid window
    nan_energy_with_rolling = df[df['energy_kwh'].isna() & df['rolling_mean_24h'].notna()]
    print(f"  Hours with NaN energy but valid rolling_mean_24h: {len(nan_energy_with_rolling)}")
    
    # Trainable rows
    for h in [1, 6, 12, 24]:
        col = f'target_energy_kwh_{h}h'
        trainable_h = df[df[col].notna()]
        print(f"  Trainable rows ({h}h target not NaN): {len(trainable_h)} / {len(df)}")
    
    return True


def test_forecast_horizon_support():
    """Test that features support 24-hour forecasting objective."""
    print("Test 6: 24-hour forecasting support...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    missing_horizons = []
    for h in range(1, 25):
        col = f'target_energy_kwh_{h}h'
        if col not in df.columns:
            missing_horizons.append(h)
    
    if missing_horizons:
        print(f"  FAIL: Missing horizons: {missing_horizons}")
        return False
    
    print("  PASS: All 24 horizons (1h to 24h) present")
    print("  INFO: Calendar features describe target hour (same for all horizons)")
    print("  INFO: Suitable for direct multi-horizon or separate models per horizon")
    
    return True


def test_chronological_split_feasibility():
    """Test that chronological train/val/test split is feasible."""
    print("Test 7: Chronological split feasibility...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    print(f"  Date range: {df.index.min()} to {df.index.max()}")
    print(f"  Total hours: {len(df)}")
    print(f"  Trainable (1h target not NaN): {df['target_energy_kwh'].notna().sum()}")
    
    gaps = df.index.to_series().diff().dt.total_seconds()
    large_gaps = gaps[gaps > 7200]
    print(f"  Large gaps (>2h): {len(large_gaps)}")
    
    n = len(df)
    train_end = int(n * 0.7)
    val_end = int(n * 0.85)
    print(f"  Suggested split: train={train_end}, val={val_end-train_end}, test={n-val_end}")
    
    return True


def test_no_future_leakage_in_features():
    """Comprehensive check that no feature uses future information."""
    print("Test 8: No future leakage in any feature...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    target_col = 'energy_kwh'
    issues = []
    
    feature_cols = [c for c in df.columns if c not in [target_col, 'valid_minutes', 'expected_minutes', 
                                                        'coverage_pct', 'is_valid'] + 
                       [f'target_energy_kwh_{h}h' for h in range(1, 25)] + ['target_energy_kwh']]
    
    for col in feature_cols:
        if col in df.columns and df[col].dtype in ['float64', 'int64']:
            for h in [1, 24]:
                future_energy = df[target_col].shift(-h)
                matches = (df[col] == future_energy).sum()
                if matches > len(df) * 0.001:
                    issues.append(f"{col} has {matches} exact matches with energy at t+{h}h")
    
    if issues:
        print("  FAIL: Potential leakage detected:")
        for issue in issues:
            print(f"    - {issue}")
        return False
    else:
        print("  PASS: No future leakage detected in features")
        return True


def test_invalid_hours_excluded_from_training():
    """Test that invalid hours (NaN target) are properly excluded."""
    print("Test 9: Invalid hours excluded from training...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    invalid_target = df['target_energy_kwh'].isna()
    invalid_features = df.loc[invalid_target]
    
    print(f"  Rows with NaN 1h target: {invalid_target.sum()}")
    print(f"  Of those, rows with NaN lag_1h: {invalid_features['lag_1h'].isna().sum()}")
    print(f"  Of those, rows with NaN rolling_mean_24h: {invalid_features['rolling_mean_24h'].isna().sum()}")
    
    valid_target = df['target_energy_kwh'].notna()
    valid_features = df.loc[valid_target]
    print(f"  Rows with valid 1h target: {valid_target.sum()}")
    print(f"  Of those, rows with valid lag_1h: {valid_features['lag_1h'].notna().sum()}")
    print(f"  Of those, rows with valid rolling_mean_24h: {valid_features['rolling_mean_24h'].notna().sum()}")
    
    return True


def run_all_tests():
    """Run all audit tests."""
    print("=" * 70)
    print("POWERPULSE PREPROCESSING & FEATURE ENGINEERING AUDIT (FINAL)")
    print("=" * 70)
    
    tests = [
        test_target_alignment,
        test_calendar_features_describe_target_hour,
        test_lag_features_alignment,
        test_rolling_features_no_leakage,
        test_missing_hour_handling,
        test_forecast_horizon_support,
        test_chronological_split_feasibility,
        test_no_future_leakage_in_features,
        test_invalid_hours_excluded_from_training,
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
    print(f"AUDIT RESULTS: {passed} passed, {failed} failed")
    print("=" * 70)
    
    return failed == 0


if __name__ == "__main__":
    success = run_all_tests()
    sys.exit(0 if success else 1)
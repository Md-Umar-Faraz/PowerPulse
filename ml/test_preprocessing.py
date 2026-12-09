#!/usr/bin/env python3
"""
Tests for preprocessing and feature engineering pipelines.
"""

import pandas as pd
import numpy as np
from pathlib import Path
import sys


PROCESSED_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_energy.csv"
FEATURES_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_features.csv"
RAW_DATA_PATH = Path(__file__).parent.parent / "data" / "raw" / "household_power_consumption.txt"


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


def test_raw_data_unchanged():
    """Verify raw dataset was not modified."""
    print("Test 1: Raw dataset integrity...")
    df = pd.read_csv(RAW_DATA_PATH, delimiter=';', nrows=5)
    expected_header = "Date;Time;Global_active_power;Global_reactive_power;Voltage;Global_intensity;Sub_metering_1;Sub_metering_2;Sub_metering_3"
    actual_header = ';'.join(df.columns)
    assert actual_header == expected_header, f"Header mismatch: {actual_header}"
    print("  PASS: Raw dataset header matches expected format")
    return True


def test_hourly_timestamps():
    """Test that processed hourly data has valid hourly timestamps."""
    print("Test 2: Hourly timestamp validity...")
    df = pd.read_csv(PROCESSED_DATA_PATH, index_col=0, parse_dates=True)
    
    assert df.index.freq is not None or len(df) > 0, "Index should have frequency or be non-empty"
    assert not df.index.duplicated().any(), "Duplicate timestamps found"
    assert (df.index.minute == 0).all(), "Not all timestamps are on the hour"
    assert (df.index.second == 0).all(), "Not all timestamps have zero seconds"
    
    print(f"  PASS: {len(df):,} hourly records, no duplicates, all on the hour")
    return True


def test_energy_calculation_correctness():
    """Test that hourly kWh calculations are mathematically correct."""
    print("Test 3: Energy calculation correctness...")
    
    raw_sample = pd.read_csv(RAW_DATA_PATH, delimiter=';', na_values=['?'], nrows=120)
    raw_sample['datetime'] = pd.to_datetime(
        raw_sample['Date'] + ' ' + raw_sample['Time'],
        format='%d/%m/%Y %H:%M:%S'
    )
    raw_sample = raw_sample.set_index('datetime').sort_index()
    
    first_hour = raw_sample.index[0].floor('h')
    hour_data = raw_sample[raw_sample.index.floor('h') == first_hour]
    valid_power = pd.to_numeric(hour_data['Global_active_power'], errors='coerce').dropna()
    
    if len(valid_power) > 0:
        manual_energy = valid_power.sum() / 60.0
        
        processed = pd.read_csv(PROCESSED_DATA_PATH, index_col=0, parse_dates=True)
        processed_energy = processed.loc[first_hour, 'energy_kwh'] if first_hour in processed.index else None
        
        if processed_energy is not None and not np.isnan(processed_energy):
            diff = abs(manual_energy - processed_energy)
            assert diff < 0.001, f"Energy mismatch: manual={manual_energy:.6f}, processed={processed_energy:.6f}, diff={diff:.6f}"
            print(f"  PASS: Manual calculation matches processed (manual={manual_energy:.6f} kWh)")
        else:
            print(f"  SKIP: First hour not in processed data or marked invalid")
    else:
        print("  SKIP: No valid power data in first hour sample")
    return True


def test_non_negative_energy():
    """Test that valid hourly energy values are non-negative."""
    print("Test 4: Non-negative energy values...")
    df = pd.read_csv(PROCESSED_DATA_PATH, index_col=0, parse_dates=True)
    valid_energy = df.loc[df['is_valid'], 'energy_kwh']
    assert (valid_energy >= 0).all(), "Negative energy values found in valid hours"
    print(f"  PASS: All {len(valid_energy):,} valid hours have non-negative energy")
    return True


def test_missing_hours_handled():
    """Test that missing/low-coverage hours are handled appropriately."""
    print("Test 5: Missing hours handling...")
    df = pd.read_csv(PROCESSED_DATA_PATH, index_col=0, parse_dates=True)
    
    invalid_hours = df.loc[~df['is_valid']]
    assert invalid_hours['energy_kwh'].isna().all(), "Invalid hours should have NaN energy"
    
    valid_hours = df.loc[df['is_valid']]
    assert valid_hours['energy_kwh'].notna().all(), "Valid hours should have energy values"
    
    print(f"  PASS: {len(invalid_hours):,} invalid hours have NaN energy, {len(valid_hours):,} valid hours have values")
    return True


def test_coverage_recorded():
    """Test that data coverage is recorded for each hour."""
    print("Test 6: Coverage recording...")
    df = pd.read_csv(PROCESSED_DATA_PATH, index_col=0, parse_dates=True)
    
    assert 'coverage_pct' in df.columns, "coverage_pct column missing"
    assert 'valid_minutes' in df.columns, "valid_minutes column missing"
    assert 'expected_minutes' in df.columns, "expected_minutes column missing"
    
    assert (df['coverage_pct'] >= 0).all() and (df['coverage_pct'] <= 100).all(), "Coverage out of range"
    assert (df['expected_minutes'] == 60).all(), "Expected minutes should be 60"
    assert (df['valid_minutes'] <= 60).all(), "Valid minutes cannot exceed 60"
    
    print(f"  PASS: Coverage recorded for all {len(df):,} hours, range [{df['coverage_pct'].min():.1f}%, {df['coverage_pct'].max():.1f}%]")
    return True


def test_lag_features_shifted():
    """Test that lag features are correctly shifted (no leakage)."""
    print("Test 7: Lag features correctly shifted...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    energy = df['energy_kwh']
    
    # lag_1h at T = energy_kwh at T (last completed hour)
    lag1_check = df['lag_1h'].equals(df['energy_kwh'])
    if not lag1_check:
        valid_mask = df['energy_kwh'].notna()
        lag1_check = (df.loc[valid_mask, 'lag_1h'] == df.loc[valid_mask, 'energy_kwh']).all()
    assert lag1_check, "lag_1h should equal current energy_kwh (last completed hour)"
    print("  PASS: lag_1h = energy_kwh at T (last completed hour)")
    
    # lag_24h at T = energy_kwh at T-23
    lag24 = df['lag_24h'].dropna()
    mismatches24 = 0
    for ts in lag24.index:
        lag_val = lag24.loc[ts]
        energy_ts = ts - pd.Timedelta(hours=23)
        if energy_ts in energy.index:
            energy_val = energy.loc[energy_ts]
            if pd.notna(energy_val) and abs(lag_val - energy_val) > 1e-9:
                mismatches24 += 1
    assert mismatches24 == 0, f"lag_24h has {mismatches24} mismatches"
    print(f"  PASS: lag_24h = energy_kwh at T-23 (verified)")
    
    # lag_168h at T = energy_kwh at T-167
    lag168 = df['lag_168h'].dropna()
    mismatches168 = 0
    for ts in lag168.index:
        lag_val = lag168.loc[ts]
        energy_ts = ts - pd.Timedelta(hours=167)
        if energy_ts in energy.index:
            energy_val = energy.loc[energy_ts]
            if pd.notna(energy_val) and abs(lag_val - energy_val) > 1e-9:
                mismatches168 += 1
    assert mismatches168 == 0, f"lag_168h has {mismatches168} mismatches"
    print(f"  PASS: lag_168h = energy_kwh at T-167 (verified)")
    
    return True


def test_rolling_features_no_leakage():
    """Test that rolling features don't include current target."""
    print("Test 8: Rolling features no leakage...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    rolling = df['rolling_mean_24h'].dropna()
    energy = df['energy_kwh'].dropna()
    common_idx = rolling.index.intersection(energy.index)
    
    exact_matches = (rolling.loc[common_idx] == energy.loc[common_idx]).sum()
    match_rate = exact_matches / len(common_idx)
    assert match_rate < 0.01, f"Rolling mean has {match_rate*100:.2f}% exact matches with current target (leakage suspected)"
    print(f"  PASS: Rolling mean leakage check passed ({match_rate*100:.4f}% exact matches)")
    
    # Verify rolling_mean_24h computation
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


def test_target_variable_shifted():
    """Test that target variable is next hour's energy."""
    print("Test 9: Target variable correctly shifted...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    energy = df['energy_kwh']
    
    for h in [1, 6, 12, 24]:
        target_col = f'target_energy_kwh_{h}h'
        target = df[target_col].dropna()
        
        expected_times = target.index + pd.Timedelta(hours=h)
        valid_mask = expected_times.isin(energy.index)
        expected_energy = energy.loc[expected_times[valid_mask]].values
        actual_target = target.loc[valid_mask].values
        
        not_na = ~np.isnan(expected_energy)
        matches = np.allclose(actual_target[not_na], expected_energy[not_na], atol=1e-9, rtol=0)
        assert matches, f"target_energy_kwh_{h}h not correctly aligned to t+{h}h"
    
    print(f"  PASS: target_energy_kwh correctly represents t+1 through t+24")
    return True


def test_calendar_features_alignment():
    """Test that calendar features are correctly aligned for each horizon."""
    print("Test 10: Calendar features alignment per horizon...")
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    
    for h in [1, 6, 12, 24]:
        cal_cols = get_calendar_feature_cols(h)
        for col in cal_cols:
            assert col in df.columns, f"Missing calendar feature: {col}"
        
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


def test_no_raw_data_modification():
    """Test that raw data file was not modified."""
    print("Test 11: Raw data file unchanged...")
    stat = RAW_DATA_PATH.stat()
    assert stat.st_size == 132960755, f"Raw file size changed: {stat.st_size}"
    print(f"  PASS: Raw file size unchanged ({stat.st_size:,} bytes)")
    return True


def run_all_tests():
    """Run all tests and report results."""
    print("=" * 70)
    print("POWERPULSE PREPROCESSING & FEATURE ENGINEERING TESTS")
    print("=" * 70)
    
    tests = [
        test_raw_data_unchanged,
        test_hourly_timestamps,
        test_energy_calculation_correctness,
        test_non_negative_energy,
        test_missing_hours_handled,
        test_coverage_recorded,
        test_lag_features_shifted,
        test_rolling_features_no_leakage,
        test_target_variable_shifted,
        test_calendar_features_alignment,
        test_no_raw_data_modification,
    ]
    
    passed = 0
    failed = 0
    
    for test in tests:
        try:
            test()
            passed += 1
        except AssertionError as e:
            print(f"  FAIL: {e}")
            failed += 1
        except Exception as e:
            print(f"  ERROR: {e}")
            failed += 1
    
    print("\n" + "=" * 70)
    print(f"TEST RESULTS: {passed} passed, {failed} failed")
    print("=" * 70)
    
    return failed == 0


if __name__ == "__main__":
    success = run_all_tests()
    sys.exit(0 if success else 1)
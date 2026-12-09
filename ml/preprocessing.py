#!/usr/bin/env python3
"""
Preprocessing pipeline for UCI Household Power Consumption dataset.
Converts minute-level data to hourly energy consumption (kWh).
"""

import pandas as pd
import numpy as np
from pathlib import Path
import sys


RAW_DATA_PATH = Path(__file__).parent.parent / "data" / "raw" / "household_power_consumption.txt"
PROCESSED_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_energy.csv"

# Coverage threshold for valid hourly records
COVERAGE_THRESHOLD = 0.90  # 90%

# Expected columns
NUMERIC_COLUMNS = [
    'Global_active_power', 'Global_reactive_power', 'Voltage',
    'Global_intensity', 'Sub_metering_1', 'Sub_metering_2', 'Sub_metering_3'
]


def read_raw_data(filepath: str, chunksize: int = 500000) -> pd.DataFrame:
    """Read raw dataset in chunks and combine."""
    print(f"Reading raw data from {filepath}...")
    
    chunks = []
    for chunk in pd.read_csv(
        filepath,
        delimiter=';',
        na_values=['?', 'nan', 'NaN', 'NA', ''],
        keep_default_na=True,
        chunksize=chunksize,
        low_memory=False,
        encoding='utf-8'
    ):
        chunks.append(chunk)
        print(f"  Loaded {len(chunk):,} rows...")
    
    df = pd.concat(chunks, ignore_index=True)
    print(f"Total rows loaded: {len(df):,}")
    return df


def parse_datetime(df: pd.DataFrame) -> pd.DataFrame:
    """Parse Date and Time columns into a single datetime index."""
    print("Parsing datetime...")
    
    # Combine Date and Time
    df['datetime'] = pd.to_datetime(
        df['Date'] + ' ' + df['Time'],
        format='%d/%m/%Y %H:%M:%S',
        errors='coerce'
    )
    
    # Check for parsing failures
    nat_count = df['datetime'].isna().sum()
    if nat_count > 0:
        print(f"  WARNING: {nat_count:,} rows failed datetime parsing")
    
    # Set datetime as index
    df = df.set_index('datetime')
    df = df.sort_index()
    
    # Drop original Date/Time columns
    df = df.drop(columns=['Date', 'Time'])
    
    print(f"  Date range: {df.index.min()} to {df.index.max()}")
    print(f"  Total records: {len(df):,}")
    return df


def convert_numeric_columns(df: pd.DataFrame) -> pd.DataFrame:
    """Convert numeric columns, handling any remaining non-numeric values."""
    print("Converting numeric columns...")
    
    for col in NUMERIC_COLUMNS:
        if col in df.columns:
            # Convert to numeric, coercing errors to NaN
            original_nulls = df[col].isna().sum()
            df[col] = pd.to_numeric(df[col], errors='coerce')
            new_nulls = df[col].isna().sum()
            converted = new_nulls - original_nulls
            if converted > 0:
                print(f"  {col}: {converted:,} non-numeric values converted to NaN")
    
    return df


def verify_timestamps(df: pd.DataFrame) -> dict:
    """Verify timestamp continuity and identify gaps."""
    print("\nVerifying timestamp continuity...")
    
    # Check for duplicate timestamps
    duplicate_timestamps = df.index.duplicated().sum()
    print(f"  Duplicate timestamps: {duplicate_timestamps:,}")
    
    # Expected frequency: 1 minute
    expected_freq = '1min'
    
    # Generate expected complete range
    expected_index = pd.date_range(
        start=df.index.min(),
        end=df.index.max(),
        freq=expected_freq
    )
    
    print(f"  Expected minutes in range: {len(expected_index):,}")
    print(f"  Actual records: {len(df):,}")
    
    # Find missing timestamps
    missing_timestamps = expected_index.difference(df.index)
    print(f"  Missing minute intervals: {len(missing_timestamps):,}")
    
    # Check intervals between consecutive timestamps
    diffs = df.index.to_series().diff().dt.total_seconds()
    non_one_min = diffs[diffs != 60]
    print(f"  Non-60-second intervals: {len(non_one_min):,}")
    
    if len(non_one_min) > 0:
        print("  Interval distribution (seconds):")
        for interval, count in non_one_min.value_counts().head(10).items():
            print(f"    {interval:.0f}s: {count:,}")
    
    # Check for DST-like transitions (gaps of ~1 hour or ~23 hours)
    large_gaps = non_one_min[non_one_min > 300]  # > 5 minutes
    if len(large_gaps) > 0:
        print(f"  Large gaps (>5 min): {len(large_gaps):,}")
        for gap, count in large_gaps.value_counts().head(10).items():
            print(f"    {gap:.0f}s ({gap/3600:.2f}h): {count:,}")
    
    return {
        'duplicate_timestamps': duplicate_timestamps,
        'expected_minutes': len(expected_index),
        'actual_records': len(df),
        'missing_intervals': len(missing_timestamps),
        'non_60s_intervals': len(non_one_min),
        'missing_timestamps': missing_timestamps
    }


def verify_missing_data(df: pd.DataFrame) -> dict:
    """Analyze missing data patterns across numeric columns."""
    print("\nAnalyzing missing data patterns...")
    
    missing_per_col = df[NUMERIC_COLUMNS].isna().sum()
    print("  Missing values per column:")
    for col, count in missing_per_col.items():
        pct = count / len(df) * 100
        print(f"    {col}: {count:,} ({pct:.2f}%)")
    
    # Check if missing values occur together (row-wise)
    missing_rows = df[NUMERIC_COLUMNS].isna().all(axis=1)
    complete_missing_rows = missing_rows.sum()
    print(f"  Rows with ALL numeric columns missing: {complete_missing_rows:,}")
    
    # Check partial missing rows
    any_missing = df[NUMERIC_COLUMNS].isna().any(axis=1)
    partial_missing = any_missing.sum() - complete_missing_rows
    print(f"  Rows with PARTIAL missing: {partial_missing:,}")
    
    # Check if missing pattern is consistent across columns
    missing_matrix = df[NUMERIC_COLUMNS].isna()
    identical_pattern = all(missing_matrix[col].equals(missing_matrix[NUMERIC_COLUMNS[0]]) 
                            for col in NUMERIC_COLUMNS[1:])
    print(f"  All columns have identical missing pattern: {identical_pattern}")
    
    return {
        'missing_per_column': missing_per_col.to_dict(),
        'complete_missing_rows': complete_missing_rows,
        'partial_missing_rows': partial_missing,
        'identical_pattern': identical_pattern
    }


def aggregate_to_hourly(df: pd.DataFrame, coverage_threshold: float = 0.90) -> pd.DataFrame:
    """
    Aggregate minute-level data to hourly energy consumption.
    
    Energy (kWh) = sum(Global_active_power / 60) for valid minutes in each hour.
    """
    print(f"\nAggregating to hourly (coverage threshold: {coverage_threshold*100:.0f}%)...")
    
    # Resample to hourly frequency (use 'h' for hour in pandas >= 2.0)
    hourly = df.resample('1h')
    
    # Calculate hourly energy: sum of (kW * 1/60 hour) = sum(kW) / 60
    hourly_energy = hourly['Global_active_power'].sum() / 60.0
    
    # Count valid readings per hour
    valid_count = hourly['Global_active_power'].count()
    
    # Expected count per hour (60 minutes)
    expected_count = 60
    
    # Coverage percentage
    coverage = valid_count / expected_count
    
    # Determine valid hours
    is_valid = coverage >= coverage_threshold
    
    # Create result DataFrame
    result = pd.DataFrame({
        'energy_kwh': hourly_energy,
        'valid_minutes': valid_count,
        'expected_minutes': expected_count,
        'coverage_pct': coverage * 100,
        'is_valid': is_valid
    })
    
    # Mark energy as NaN for invalid hours
    result.loc[~is_valid, 'energy_kwh'] = np.nan
    
    print(f"  Total hourly intervals: {len(result):,}")
    print(f"  Valid hours (>= {coverage_threshold*100:.0f}%): {is_valid.sum():,}")
    print(f"  Invalid hours (< {coverage_threshold*100:.0f}%): {(~is_valid).sum():,}")
    print(f"  Mean coverage: {coverage.mean()*100:.2f}%")
    print(f"  Min coverage: {coverage.min()*100:.2f}%")
    print(f"  Max coverage: {coverage.max()*100:.2f}%")
    
    # Coverage distribution
    print("  Coverage distribution:")
    for threshold in [0.0, 0.5, 0.75, 0.9, 0.95, 0.99, 1.0]:
        pct = (coverage >= threshold).sum() / len(coverage) * 100
        print(f"    >= {threshold*100:.0f}%: {pct:.2f}%")
    
    return result


def save_processed_data(df: pd.DataFrame, filepath: Path):
    """Save processed hourly data to CSV."""
    print(f"\nSaving processed data to {filepath}...")
    filepath.parent.mkdir(parents=True, exist_ok=True)
    df.to_csv(filepath)
    print(f"  Saved {len(df):,} hourly records")


def main():
    print("=" * 70)
    print("POWERPULSE PREPROCESSING PIPELINE")
    print("=" * 70)
    
    # 1. Read raw data
    df = read_raw_data(RAW_DATA_PATH)
    
    # 2. Parse datetime
    df = parse_datetime(df)
    
    # 3. Convert numeric columns
    df = convert_numeric_columns(df)
    
    # 4. Verify timestamps
    timestamp_info = verify_timestamps(df)
    
    # 5. Verify missing data
    missing_info = verify_missing_data(df)
    
    # 6. Aggregate to hourly
    hourly_df = aggregate_to_hourly(df, COVERAGE_THRESHOLD)
    
    # 7. Save processed data
    save_processed_data(hourly_df, PROCESSED_DATA_PATH)
    
    print("\n" + "=" * 70)
    print("PREPROCESSING COMPLETE")
    print("=" * 70)
    
    return hourly_df, timestamp_info, missing_info


if __name__ == "__main__":
    main()
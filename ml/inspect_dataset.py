#!/usr/bin/env python3
"""
Dataset inspection script for UCI Individual Household Electric Power Consumption dataset.
Reads the dataset in chunks to handle large file size efficiently.
"""

import pandas as pd
import numpy as np
from pathlib import Path
import sys


def inspect_dataset(filepath: str, chunksize: int = 100000):
    """
    Inspect the household power consumption dataset.
    
    Args:
        filepath: Path to the dataset file
        chunksize: Number of rows to read per chunk
    """
    print("=" * 70)
    print("POWERPULSE DATASET INSPECTION")
    print("=" * 70)
    print(f"\nFile: {filepath}")
    print(f"File size: {Path(filepath).stat().st_size / (1024**2):.2f} MB")
    
    # First, let's detect the delimiter and read a small sample
    print("\n--- Detecting file format ---")
    with open(filepath, 'r', encoding='utf-8') as f:
        first_line = f.readline().strip()
        second_line = f.readline().strip()
        print(f"First line (header): {first_line}")
        print(f"Second line (data):  {second_line}")
    
    # Detect delimiter
    if ';' in first_line:
        delimiter = ';'
    elif ',' in first_line:
        delimiter = ','
    elif '\t' in first_line:
        delimiter = '\t'
    else:
        delimiter = None
    print(f"Detected delimiter: '{delimiter}'")
    
    # Read column names
    if delimiter:
        columns = first_line.split(delimiter)
    else:
        columns = first_line.split()
    print(f"Columns ({len(columns)}): {columns}")
    
    # Now read in chunks for full inspection
    print("\n--- Reading dataset in chunks ---")
    
    total_rows = 0
    all_dtypes = None
    missing_counts = None
    first_chunk = True
    first_rows = None
    last_rows = None
    date_min = None
    date_max = None
    duplicate_count = 0
    seen_indices = set()
    
    # Expected columns based on UCI dataset
    expected_cols = [
        'Date', 'Time', 'Global_active_power', 'Global_reactive_power',
        'Voltage', 'Global_intensity', 'Sub_metering_1', 'Sub_metering_2', 'Sub_metering_3'
    ]
    
    try:
        for chunk in pd.read_csv(
            filepath,
            delimiter=delimiter,
            na_values=['?', 'nan', 'NaN', 'NA', ''],
            keep_default_na=True,
            chunksize=chunksize,
            low_memory=False,
            encoding='utf-8'
        ):
            total_rows += len(chunk)
            
            # Capture first 5 rows from first chunk
            if first_chunk:
                first_rows = chunk.head(5).copy()
                first_chunk = False
            
            # Always update last_rows to get last 5 rows of entire dataset
            last_rows = chunk.tail(5).copy()
            
            # Track dtypes (from first chunk)
            if all_dtypes is None:
                all_dtypes = chunk.dtypes
            
            # Track missing values
            chunk_missing = chunk.isnull().sum()
            if missing_counts is None:
                missing_counts = chunk_missing
            else:
                missing_counts += chunk_missing
            
            # Parse datetime for range checking
            if 'Date' in chunk.columns and 'Time' in chunk.columns:
                chunk['datetime'] = pd.to_datetime(
                    chunk['Date'] + ' ' + chunk['Time'],
                    format='%d/%m/%Y %H:%M:%S',
                    errors='coerce'
                )
                chunk_date_min = chunk['datetime'].min()
                chunk_date_max = chunk['datetime'].max()
                
                if date_min is None or (chunk_date_min is not None and chunk_date_min < date_min):
                    date_min = chunk_date_min
                if date_max is None or (chunk_date_max is not None and chunk_date_max > date_max):
                    date_max = chunk_date_max
            
            # Check for duplicates within chunk
            chunk_dupes = chunk.duplicated().sum()
            duplicate_count += chunk_dupes
            
            # Progress indicator
            if total_rows % 500000 == 0:
                print(f"  Processed {total_rows:,} rows...")
    
    except Exception as e:
        print(f"\nError reading dataset: {e}")
        return
    
    print(f"\nTotal rows processed: {total_rows:,}")
    
    # Display results
    print("\n" + "=" * 70)
    print("INSPECTION RESULTS")
    print("=" * 70)
    
    print(f"\n1. TOTAL RECORDS: {total_rows:,}")
    
    print("\n2. COLUMN NAMES & DATA TYPES:")
    for col, dtype in all_dtypes.items():
        print(f"   {col}: {dtype}")
    
    print("\n3. FIRST 5 RECORDS:")
    if first_rows is not None:
        pd.set_option('display.max_columns', None)
        pd.set_option('display.width', 200)
        pd.set_option('display.max_colwidth', 30)
        print(first_rows.to_string())
    
    print("\n4. LAST 5 RECORDS:")
    if last_rows is not None:
        print(last_rows.to_string())
    
    print("\n5. DATE RANGE:")
    if date_min is not None and date_max is not None:
        print(f"   Start: {date_min}")
        print(f"   End:   {date_max}")
        print(f"   Span:  {(date_max - date_min).days} days")
    else:
        print("   Could not determine date range")
    
    print("\n6. MISSING VALUES PER COLUMN:")
    if missing_counts is not None:
        for col, count in missing_counts.items():
            pct = (count / total_rows * 100) if total_rows > 0 else 0
            print(f"   {col}: {count:,} ({pct:.2f}%)")
    
    print(f"\n7. DUPLICATE RECORDS: {duplicate_count:,}")
    
    print("\n8. INVALID/UNUSUAL VALUES CHECK:")
    # Re-read a sample to check for unusual values in key columns
    sample_df = pd.read_csv(
        filepath,
        delimiter=delimiter,
        na_values=['?', 'nan', 'NaN', 'NA', ''],
        nrows=min(10000, total_rows),
        low_memory=False,
        encoding='utf-8'
    )
    
    key_columns = [
        'Global_active_power', 'Global_reactive_power', 'Voltage',
        'Global_intensity', 'Sub_metering_1', 'Sub_metering_2', 'Sub_metering_3'
    ]
    
    for col in key_columns:
        if col in sample_df.columns:
            # Convert to numeric, coercing errors
            numeric_series = pd.to_numeric(sample_df[col], errors='coerce')
            non_numeric = numeric_series.isnull().sum() - sample_df[col].isnull().sum()
            if non_numeric > 0:
                print(f"   {col}: {non_numeric} non-numeric values found")
            
            # Check for negative values (where inappropriate)
            if col in ['Global_active_power', 'Voltage', 'Global_intensity']:
                neg_count = (numeric_series < 0).sum()
                if neg_count > 0:
                    print(f"   {col}: {neg_count} negative values found")
            
            # Basic stats
            print(f"   {col}: min={numeric_series.min():.4f}, max={numeric_series.max():.4f}, "
                  f"mean={numeric_series.mean():.4f}, std={numeric_series.std():.4f}")
    
    print("\n9. TIMESTAMP CONTINUITY CHECK (1-minute intervals):")
    if date_min is not None and date_max is not None:
        expected_minutes = int((date_max - date_min).total_seconds() / 60) + 1
        print(f"   Expected minutes in range: {expected_minutes:,}")
        print(f"   Actual records: {total_rows:,}")
        print(f"   Coverage: {total_rows/expected_minutes*100:.2f}%")
        
        # Check a sample for continuity
        sample_df['datetime'] = pd.to_datetime(
            sample_df['Date'] + ' ' + sample_df['Time'],
            format='%d/%m/%Y %H:%M:%S',
            errors='coerce'
        )
        sample_df = sample_df.sort_values('datetime')
        time_diffs = sample_df['datetime'].diff().dt.total_seconds()
        non_one_min = (time_diffs != 60).sum()
        print(f"   Non-1-minute intervals in sample: {non_one_min}")
        if non_one_min > 0 and non_one_min < len(sample_df):
            print(f"   Gap distribution (seconds):")
            gap_counts = time_diffs[time_diffs != 60].value_counts().head(10)
            for gap, count in gap_counts.items():
                print(f"     {gap:.0f}s: {count}")
    
    print("\n" + "=" * 70)
    print("INSPECTION COMPLETE")
    print("=" * 70)


if __name__ == "__main__":
    dataset_path = Path(__file__).parent.parent / "data" / "raw" / "household_power_consumption.txt"
    
    if not dataset_path.exists():
        print(f"Error: Dataset not found at {dataset_path}")
        sys.exit(1)
    
    inspect_dataset(str(dataset_path))
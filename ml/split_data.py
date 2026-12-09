#!/usr/bin/env python3
"""
Chronological dataset splitting for time-series forecasting.
Implements 70/15/15 train/val/test split with proper boundary handling.
"""

import pandas as pd
import numpy as np
from pathlib import Path
import json


FEATURES_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_features.csv"
SPLIT_METADATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "split_metadata.json"


# Feature columns (excluding targets and metadata)
TARGET_COLS = [f'target_energy_kwh_{h}h' for h in range(1, 25)] + ['target_energy_kwh']
METADATA_COLS = ['energy_kwh', 'valid_minutes', 'expected_minutes', 'coverage_pct', 'is_valid']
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


def load_features(filepath: str) -> pd.DataFrame:
    """Load feature dataset."""
    print(f"Loading features from {filepath}...")
    df = pd.read_csv(filepath, index_col=0, parse_dates=True)
    df.index.name = 'datetime'
    print(f"  Loaded {len(df):,} records")
    print(f"  Date range: {df.index.min()} to {df.index.max()}")
    return df


def prepare_training_data(df: pd.DataFrame, horizon: int = 1) -> tuple:
    """
    Prepare clean training data for a specific horizon.
    
    Returns X, y where:
    - X: features (rows with no NaN in features or target)
    - y: target for the specified horizon
    """
    target_col = f'target_energy_kwh_{horizon}h'
    
    # Select feature and target columns
    feature_cols = get_feature_cols_for_horizon(horizon)
    X_df = df[feature_cols].copy()
    y_series = df[target_col].copy()
    
    # Find rows with no NaN in features OR target
    valid_mask = X_df.notna().all(axis=1) & y_series.notna()
    
    X_clean = X_df[valid_mask]
    y_clean = y_series[valid_mask]
    
    print(f"  Horizon {horizon}h: {len(X_clean):,} clean samples (from {len(df):,} total)")
    print(f"    Feature NaN rows: {X_df.isna().any(axis=1).sum():,}")
    print(f"    Target NaN rows: {y_series.isna().sum():,}")
    
    return X_clean, y_clean


def chronological_split(X: pd.DataFrame, y: pd.Series, train_ratio: float = 0.7, val_ratio: float = 0.15):
    """
    Split data chronologically: train -> val -> test.
    
    Returns dictionaries with train/val/test splits.
    """
    n = len(X)
    train_end = int(n * train_ratio)
    val_end = int(n * (train_ratio + val_ratio))
    
    splits = {
        'train': (X.iloc[:train_end], y.iloc[:train_end]),
        'val': (X.iloc[train_end:val_end], y.iloc[train_end:val_end]),
        'test': (X.iloc[val_end:], y.iloc[val_end:])
    }
    
    return splits


def compute_split_boundaries(df: pd.DataFrame, train_ratio: float = 0.7, val_ratio: float = 0.15) -> dict:
    """
    Compute exact date boundaries for 70/15/15 split on the full dataset.
    This ensures consistent splits across all horizons.
    """
    # Use the full dataset to compute boundaries
    n = len(df)
    train_end = int(n * train_ratio)
    val_end = int(n * (train_ratio + val_ratio))
    
    boundaries = {
        'train_start': df.index[0],
        'train_end': df.index[train_end - 1],
        'val_start': df.index[train_end],
        'val_end': df.index[val_end - 1],
        'test_start': df.index[val_end],
        'test_end': df.index[-1],
        'train_count': train_end,
        'val_count': val_end - train_end,
        'test_count': n - val_end
    }
    
    return boundaries


def get_horizon_splits(df: pd.DataFrame, horizon: int, boundaries: dict) -> dict:
    """
    Get train/val/test splits for a specific horizon, using pre-computed boundaries
    but filtering for valid (non-NaN) samples within each split.
    """
    target_col = f'target_energy_kwh_{horizon}h'
    feature_cols = get_feature_cols_for_horizon(horizon)
    
    X_df = df[feature_cols].copy()
    y_series = df[target_col].copy()
    
    # Split by position using boundaries
    train_end = boundaries['train_count']
    val_end = boundaries['train_count'] + boundaries['val_count']
    
    X_train_raw = X_df.iloc[:train_end]
    y_train_raw = y_series.iloc[:train_end]
    X_val_raw = X_df.iloc[train_end:val_end]
    y_val_raw = y_series.iloc[train_end:val_end]
    X_test_raw = X_df.iloc[val_end:]
    y_test_raw = y_series.iloc[val_end:]
    
    # Filter for valid (non-NaN) samples within each split
    train_valid = X_train_raw.notna().all(axis=1) & y_train_raw.notna()
    val_valid = X_val_raw.notna().all(axis=1) & y_val_raw.notna()
    test_valid = X_test_raw.notna().all(axis=1) & y_test_raw.notna()
    
    splits = {
        'train': (X_train_raw[train_valid], y_train_raw[train_valid]),
        'val': (X_val_raw[val_valid], y_val_raw[val_valid]),
        'test': (X_test_raw[test_valid], y_test_raw[test_valid]),
        'raw_counts': {
            'train_raw': len(X_train_raw),
            'val_raw': len(X_val_raw),
            'test_raw': len(X_test_raw)
        },
        'valid_counts': {
            'train': train_valid.sum(),
            'val': val_valid.sum(),
            'test': test_valid.sum()
        }
    }
    
    return splits


def save_split_metadata(boundaries: dict, horizon_splits: dict):
    """Save split metadata for reproducibility."""
    metadata = {
        'split_ratios': {'train': 0.7, 'val': 0.15, 'test': 0.15},
        'boundaries': {k: str(v) if isinstance(v, pd.Timestamp) else v 
                      for k, v in boundaries.items()},
        'base_feature_columns': BASE_FEATURE_COLS,
        'calendar_feature_names': CALENDAR_FEATURE_NAMES,
        'feature_columns': {f'{h}h': get_feature_cols_for_horizon(h) for h in range(1, 25)},
        'target_columns': TARGET_COLS,
        'horizon_details': {}
    }
    
    for h in range(1, 25):
        if h in horizon_splits:
            splits = horizon_splits[h]
            metadata['horizon_details'][f'{h}h'] = {
                'train_samples': int(splits['valid_counts']['train']),
                'val_samples': int(splits['valid_counts']['val']),
                'test_samples': int(splits['valid_counts']['test']),
                'train_raw': int(splits['raw_counts']['train_raw']),
                'val_raw': int(splits['raw_counts']['val_raw']),
                'test_raw': int(splits['raw_counts']['test_raw'])
            }
    
    with open(SPLIT_METADATA_PATH, 'w') as f:
        json.dump(metadata, f, indent=2)
    
    print(f"Split metadata saved to {SPLIT_METADATA_PATH}")


def main():
    print("=" * 70)
    print("POWERPULSE CHRONOLOGICAL DATASET SPLITTING")
    print("=" * 70)
    
    # Load features
    df = load_features(FEATURES_DATA_PATH)
    
    # Compute split boundaries on full dataset
    boundaries = compute_split_boundaries(df)
    
    print("\nSplit boundaries (70/15/15):")
    print(f"  Train: {boundaries['train_start']} to {boundaries['train_end']} ({boundaries['train_count']:,} rows)")
    print(f"  Val:   {boundaries['val_start']} to {boundaries['val_end']} ({boundaries['val_count']:,} rows)")
    print(f"  Test:  {boundaries['test_start']} to {boundaries['test_end']} ({boundaries['test_count']:,} rows)")
    
    # Get splits for all horizons
    horizon_splits = {}
    for h in range(1, 25):
        splits = get_horizon_splits(df, h, boundaries)
        horizon_splits[h] = splits
        print(f"  Horizon {h:2d}h: train={splits['valid_counts']['train']:,}, val={splits['valid_counts']['val']:,}, test={splits['valid_counts']['test']:,}")
    
    # Save metadata
    save_split_metadata(boundaries, horizon_splits)
    
    print("\n" + "=" * 70)
    print("SPLITTING COMPLETE")
    print("=" * 70)
    
    return boundaries, horizon_splits


if __name__ == "__main__":
    main()
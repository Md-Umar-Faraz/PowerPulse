#!/usr/bin/env python3
"""
Model training for PowerPulse electricity consumption forecasting.
Trains Random Forest and Gradient Boosting models for 24 forecast horizons.
Uses horizon-specific features (including calendar features for each target hour).
"""

import pandas as pd
import numpy as np
from pathlib import Path
import joblib
import json
import time
import argparse
from sklearn.ensemble import RandomForestRegressor, GradientBoostingRegressor
from sklearn.metrics import mean_absolute_error, mean_squared_error


FEATURES_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_features.csv"
SPLIT_METADATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "split_metadata.json"
MODELS_DIR = Path(__file__).parent.parent / "ml" / "models"
MODEL_COMPARISON_PATH = Path(__file__).parent.parent / "data" / "processed" / "model_comparison.csv"


# Base feature columns that are horizon-independent
BASE_FEATURE_COLS = [
    'lag_1h', 'lag_24h', 'lag_48h', 'lag_168h',
    'rolling_mean_24h', 'rolling_mean_168h', 'rolling_std_24h', 'rolling_std_168h'
]

# Calendar feature names
CALENDAR_FEATURE_NAMES = [
    'hour', 'day_of_week', 'day_of_month', 'month', 'is_weekend',
    'hour_sin', 'hour_cos', 'dow_sin', 'dow_cos', 'month_sin', 'month_cos'
]


def get_calendar_feature_cols(horizon: int) -> list:
    """Get calendar feature column names for a specific horizon."""
    return [f'{name}_{horizon}h' for name in CALENDAR_FEATURE_NAMES]


def get_feature_cols_for_horizon(horizon: int) -> list:
    """Get all feature column names for a specific horizon."""
    return BASE_FEATURE_COLS + get_calendar_feature_cols(horizon)


def load_data():
    """Load features and split metadata."""
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    with open(SPLIT_METADATA_PATH, 'r') as f:
        metadata = json.load(f)
    return df, metadata


def get_horizon_splits(df: pd.DataFrame, horizon: int, metadata: dict):
    """Get train/val/test splits for a specific horizon."""
    boundaries = metadata['boundaries']
    train_end = boundaries['train_count']
    val_end = train_end + boundaries['val_count']
    target_col = f'target_energy_kwh_{horizon}h'
    
    feature_cols = get_feature_cols_for_horizon(horizon)
    X_df = df[feature_cols].copy()
    y_series = df[target_col].copy()
    
    # Split by position
    X_train_raw = X_df.iloc[:train_end]
    y_train_raw = y_series.iloc[:train_end]
    X_val_raw = X_df.iloc[train_end:val_end]
    y_val_raw = y_series.iloc[train_end:val_end]
    X_test_raw = X_df.iloc[val_end:]
    y_test_raw = y_series.iloc[val_end:]
    
    # Filter for valid samples
    train_valid = X_train_raw.notna().all(axis=1) & y_train_raw.notna()
    val_valid = X_val_raw.notna().all(axis=1) & y_val_raw.notna()
    test_valid = X_test_raw.notna().all(axis=1) & y_test_raw.notna()
    
    splits = {
        'train': (X_train_raw[train_valid], y_train_raw[train_valid]),
        'val': (X_val_raw[val_valid], y_val_raw[val_valid]),
        'test': (X_test_raw[test_valid], y_test_raw[test_valid]),
    }
    
    return splits


def train_random_forest(X_train, y_train, X_val, y_val, horizon: int, n_estimators=100, max_depth=15, random_state=42):
    """Train Random Forest model."""
    print(f"  Training Random Forest (n_estimators={n_estimators}, max_depth={max_depth})...")
    
    model = RandomForestRegressor(
        n_estimators=n_estimators,
        max_depth=max_depth,
        min_samples_split=5,
        min_samples_leaf=2,
        n_jobs=1,  # Single job to avoid memory issues
        random_state=random_state,
        verbose=0
    )
    
    start_time = time.time()
    model.fit(X_train, y_train)
    train_time = time.time() - start_time
    
    # Validation metrics
    y_val_pred = model.predict(X_val)
    val_mae = mean_absolute_error(y_val, y_val_pred)
    val_rmse = np.sqrt(mean_squared_error(y_val, y_val_pred))
    
    return model, val_mae, val_rmse, train_time


def train_gradient_boosting(X_train, y_train, X_val, y_val, horizon: int, n_estimators=100, max_depth=5, learning_rate=0.1, random_state=42):
    """Train Gradient Boosting model."""
    print(f"  Training Gradient Boosting (n_estimators={n_estimators}, max_depth={max_depth}, lr={learning_rate})...")
    
    model = GradientBoostingRegressor(
        n_estimators=n_estimators,
        max_depth=max_depth,
        learning_rate=learning_rate,
        min_samples_split=5,
        min_samples_leaf=2,
        random_state=random_state,
        verbose=0
    )
    
    start_time = time.time()
    model.fit(X_train, y_train)
    train_time = time.time() - start_time
    
    # Validation metrics
    y_val_pred = model.predict(X_val)
    val_mae = mean_absolute_error(y_val, y_val_pred)
    val_rmse = np.sqrt(mean_squared_error(y_val, y_val_pred))
    
    return model, val_mae, val_rmse, train_time


def evaluate_on_test(model, X_test, y_test):
    """Evaluate model on test set."""
    y_pred = model.predict(X_test)
    mae = mean_absolute_error(y_test, y_pred)
    rmse = np.sqrt(mean_squared_error(y_test, y_pred))
    return mae, rmse, y_pred


def save_model(model, model_name: str, horizon: int, metadata: dict):
    """Save trained model with metadata."""
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    
    model_path = MODELS_DIR / f"{model_name}_horizon_{horizon}h.joblib"
    meta_path = MODELS_DIR / f"{model_name}_horizon_{horizon}h_meta.json"
    
    joblib.dump(model, model_path)
    
    feature_cols = get_feature_cols_for_horizon(horizon)
    
    meta = {
        'model_name': model_name,
        'horizon': f'{horizon}h',
        'model_type': type(model).__name__,
        'feature_names': feature_cols,
        'training_date_range': metadata.get('training_date_range', ''),
        'val_mae': metadata.get('val_mae', 0),
        'val_rmse': metadata.get('val_rmse', 0),
        'test_mae': metadata.get('test_mae', 0),
        'test_rmse': metadata.get('test_rmse', 0),
        'train_samples': metadata.get('train_samples', 0),
        'val_samples': metadata.get('val_samples', 0),
        'test_samples': metadata.get('test_samples', 0),
        'hyperparameters': metadata.get('hyperparameters', {}),
        'train_time_seconds': metadata.get('train_time_seconds', 0)
    }
    
    with open(meta_path, 'w') as f:
        json.dump(meta, f, indent=2)
    
    print(f"    Saved: {model_path}")
    return model_path


def train_all_horizons(horizons=None):
    """Train models for specified horizons (default: all 24 horizons)."""
    print("=" * 70)
    print("POWERPULSE MODEL TRAINING (HORIZON-SPECIFIC FEATURES)")
    print("=" * 70)
    
    df, split_metadata = load_data()
    
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    
    if horizons is None:
        horizons = list(range(1, 25))
    
    all_results = []
    
    for horizon in horizons:
        print(f"\n{'='*50}")
        print(f"HORIZON {horizon}h")
        print(f"{'='*50}")
        
        splits = get_horizon_splits(df, horizon, split_metadata)
        X_train, y_train = splits['train']
        X_val, y_val = splits['val']
        X_test, y_test = splits['test']
        
        print(f"  Train: {len(X_train):,} samples")
        print(f"  Val:   {len(X_val):,} samples")
        print(f"  Test:  {len(X_test):,} samples")
        print(f"  Features: {len(X_train.columns)} ({len(BASE_FEATURE_COLS)} base + {len(X_train.columns) - len(BASE_FEATURE_COLS)} calendar)")
        
        if len(X_train) == 0:
            print(f"  SKIP: No training data for horizon {horizon}h")
            continue
        
        # --- Random Forest ---
        rf_model, rf_val_mae, rf_val_rmse, rf_train_time = train_random_forest(
            X_train, y_train, X_val, y_val, horizon
        )
        
        rf_test_mae, rf_test_rmse, rf_test_pred = evaluate_on_test(rf_model, X_test, y_test)
        
        rf_meta = {
            'model_name': 'RandomForest',
            'horizon': horizon,
            'training_date_range': f"{split_metadata['boundaries']['train_start']} to {split_metadata['boundaries']['train_end']}",
            'val_mae': rf_val_mae,
            'val_rmse': rf_val_rmse,
            'test_mae': rf_test_mae,
            'test_rmse': rf_test_rmse,
            'train_samples': len(X_train),
            'val_samples': len(X_val),
            'test_samples': len(X_test),
            'hyperparameters': {'n_estimators': 100, 'max_depth': 15, 'min_samples_split': 5, 'min_samples_leaf': 2},
            'train_time_seconds': rf_train_time
        }
        save_model(rf_model, 'RandomForest', horizon, rf_meta)
        
        all_results.append({
            'model': 'RandomForest',
            'horizon': f'{horizon}h',
            'val_mae': rf_val_mae,
            'val_rmse': rf_val_rmse,
            'val_samples': len(X_val),
            'test_mae': rf_test_mae,
            'test_rmse': rf_test_rmse,
            'test_samples': len(X_test),
            'train_time_sec': rf_train_time
        })
        
        print(f"  RF Val: MAE={rf_val_mae:.4f}, RMSE={rf_val_rmse:.4f} | Test: MAE={rf_test_mae:.4f}, RMSE={rf_test_rmse:.4f} | Time: {rf_train_time:.1f}s")
        
        # --- Gradient Boosting ---
        gb_model, gb_val_mae, gb_val_rmse, gb_train_time = train_gradient_boosting(
            X_train, y_train, X_val, y_val, horizon
        )
        
        gb_test_mae, gb_test_rmse, gb_test_pred = evaluate_on_test(gb_model, X_test, y_test)
        
        gb_meta = {
            'model_name': 'GradientBoosting',
            'horizon': horizon,
            'training_date_range': f"{split_metadata['boundaries']['train_start']} to {split_metadata['boundaries']['train_end']}",
            'val_mae': gb_val_mae,
            'val_rmse': gb_val_rmse,
            'test_mae': gb_test_mae,
            'test_rmse': gb_test_rmse,
            'train_samples': len(X_train),
            'val_samples': len(X_val),
            'test_samples': len(X_test),
            'hyperparameters': {'n_estimators': 100, 'max_depth': 5, 'learning_rate': 0.1, 'min_samples_split': 5, 'min_samples_leaf': 2},
            'train_time_seconds': gb_train_time
        }
        save_model(gb_model, 'GradientBoosting', horizon, gb_meta)
        
        all_results.append({
            'model': 'GradientBoosting',
            'horizon': f'{horizon}h',
            'val_mae': gb_val_mae,
            'val_rmse': gb_val_rmse,
            'val_samples': len(X_val),
            'test_mae': gb_test_mae,
            'test_rmse': gb_test_rmse,
            'test_samples': len(X_test),
            'train_time_sec': gb_train_time
        })
        
        print(f"  GB Val: MAE={gb_val_mae:.4f}, RMSE={gb_val_rmse:.4f} | Test: MAE={gb_test_mae:.4f}, RMSE={gb_test_rmse:.4f} | Time: {gb_train_time:.1f}s")
    
    # Save comparison (only overwrite full comparison when training all 24 horizons)
    results_df = pd.DataFrame(all_results)
    if len(horizons) == 24:
        results_df.to_csv(MODEL_COMPARISON_PATH, index=False)
        print(f"\nModel comparison saved to {MODEL_COMPARISON_PATH}")
    
    # Print summary
    print("\n" + "=" * 70)
    print("TRAINING SUMMARY")
    print("=" * 70)
    for model_name in ['RandomForest', 'GradientBoosting']:
        model_results = results_df[results_df['model'] == model_name]
        print(f"\n{model_name}:")
        print(f"  Overall Val MAE: {model_results['val_mae'].mean():.4f}, RMSE: {model_results['val_rmse'].mean():.4f}")
        print(f"  Overall Test MAE: {model_results['test_mae'].mean():.4f}, RMSE: {model_results['test_rmse'].mean():.4f}")
        print(f"  Total train time: {model_results['train_time_sec'].sum():.1f}s")
    
    print("\n" + "=" * 70)
    print("TRAINING COMPLETE")
    print("=" * 70)
    
    return results_df


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description='Train PowerPulse forecasting models')
    parser.add_argument('--horizon', type=int, nargs='+', help='Specific horizon(s) to train (1-24). Defaults to all 24.')
    args = parser.parse_args()
    train_all_horizons(horizons=args.horizon)
#!/usr/bin/env python3
"""
Seasonal Naive Baseline for electricity consumption forecasting.
Uses same hour previous day (24h lag) as prediction for each horizon.
"""

import pandas as pd
import numpy as np
from pathlib import Path
import json


FEATURES_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_features.csv"
SPLIT_METADATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "split_metadata.json"
BASELINE_RESULTS_PATH = Path(__file__).parent.parent / "data" / "processed" / "baseline_results.csv"


def load_data():
    """Load features and split metadata."""
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    with open(SPLIT_METADATA_PATH, 'r') as f:
        metadata = json.load(f)
    return df, metadata


def seasonal_naive_predict(df: pd.DataFrame, horizon: int) -> pd.Series:
    """
    Seasonal naive prediction: use same hour previous day.
    
    For horizon h, prediction at time T is energy at T + h - 24.
    Since we forecast at origin T, and target is energy at T+h,
    the naive prediction uses the known value at T+h-24 (same hour previous day).
    """
    target_col = f'target_energy_kwh_{horizon}h'
    
    # The seasonal naive prediction for horizon h at time T
    # is the actual energy at T + h - 24
    # In our feature alignment:
    # - lag_24h at T = energy[T-23] (same hour prev day for target T+1)
    # For target T+h, we need energy at T+h-24
    energy = df['energy_kwh']
    
    # Prediction at T for horizon h = energy at T+h-24
    # = shift energy by -(h-24) = shift by 24-h
    pred = energy.shift(24 - horizon)
    
    pred.name = f'pred_naive_{horizon}h'
    return pred


def evaluate_baseline():
    """Evaluate seasonal naive baseline on val and test splits."""
    df, metadata = load_data()
    
    boundaries = metadata['boundaries']
    train_end = boundaries['train_count']
    val_end = train_end + boundaries['val_count']
    
    results = []
    
    for h in range(1, 25):
        target_col = f'target_energy_kwh_{h}h'
        pred = seasonal_naive_predict(df, h)
        
        # Validation split
        val_mask = (pred.index >= boundaries['val_start']) & (pred.index <= boundaries['val_end'])
        y_val = df.loc[val_mask, target_col]
        p_val = pred.loc[val_mask]
        
        # Test split
        test_mask = pred.index >= boundaries['test_start']
        y_test = df.loc[test_mask, target_col]
        p_test = pred.loc[test_mask]
        
        # Valid (non-NaN) pairs
        val_valid = y_val.notna() & p_val.notna()
        test_valid = y_test.notna() & p_test.notna()
        
        if val_valid.sum() > 0:
            yv = y_val[val_valid]
            pv = p_val[val_valid]
            mae_val = np.mean(np.abs(yv - pv))
            rmse_val = np.sqrt(np.mean((yv - pv) ** 2))
        else:
            mae_val = rmse_val = np.nan
        
        if test_valid.sum() > 0:
            yt = y_test[test_valid]
            pt = p_test[test_valid]
            mae_test = np.mean(np.abs(yt - pt))
            rmse_test = np.sqrt(np.mean((yt - pt) ** 2))
        else:
            mae_test = rmse_test = np.nan
        
        results.append({
            'model': 'SeasonalNaive',
            'horizon': f'{h}h',
            'val_mae': mae_val,
            'val_rmse': rmse_val,
            'val_samples': int(val_valid.sum()),
            'test_mae': mae_test,
            'test_rmse': rmse_test,
            'test_samples': int(test_valid.sum())
        })
        
        print(f"Horizon {h:2d}h: Val MAE={mae_val:.4f}, RMSE={rmse_val:.4f} ({val_valid.sum()} samples) | "
              f"Test MAE={mae_test:.4f}, RMSE={rmse_test:.4f} ({test_valid.sum()} samples)")
    
    results_df = pd.DataFrame(results)
    results_df.to_csv(BASELINE_RESULTS_PATH, index=False)
    print(f"\nBaseline results saved to {BASELINE_RESULTS_PATH}")
    
    # Overall metrics
    val_mae_overall = results_df['val_mae'].mean()
    val_rmse_overall = results_df['val_rmse'].mean()
    test_mae_overall = results_df['test_mae'].mean()
    test_rmse_overall = results_df['test_rmse'].mean()
    
    print(f"\nOverall Validation: MAE={val_mae_overall:.4f}, RMSE={val_rmse_overall:.4f}")
    print(f"Overall Test: MAE={test_mae_overall:.4f}, RMSE={test_rmse_overall:.4f}")
    
    return results_df


def peak_hour_evaluation(df: pd.DataFrame, metadata: dict):
    """Evaluate baseline on peak hours (typically 17-21)."""
    boundaries = metadata['boundaries']
    train_end = boundaries['train_count']
    val_end = train_end + boundaries['val_count']
    
    print("\nPeak hour evaluation (17:00-21:00):")
    
    for h in [1, 6, 12, 24]:
        target_col = f'target_energy_kwh_{h}h'
        pred = seasonal_naive_predict(df, h)
        
        # Validation peak hours
        val_mask = (pred.index >= boundaries['val_start']) & (pred.index <= boundaries['val_end'])
        peak_mask = (pred.index.hour >= 17) & (pred.index.hour <= 21)
        combined = val_mask & peak_mask
        
        y_val = df.loc[combined, target_col]
        p_val = pred.loc[combined]
        valid = y_val.notna() & p_val.notna()
        
        if valid.sum() > 0:
            yv = y_val[valid]
            pv = p_val[valid]
            mae = np.mean(np.abs(yv - pv))
            rmse = np.sqrt(np.mean((yv - pv) ** 2))
            print(f"  Horizon {h:2d}h: Peak MAE={mae:.4f}, RMSE={rmse:.4f} ({valid.sum()} samples)")
        else:
            print(f"  Horizon {h:2d}h: No peak samples")


if __name__ == "__main__":
    print("=" * 70)
    print("POWERPULSE SEASONAL NAIVE BASELINE")
    print("=" * 70)
    
    df, metadata = load_data()
    results = evaluate_baseline()
    peak_hour_evaluation(df, metadata)
    
    print("\n" + "=" * 70)
    print("BASELINE EVALUATION COMPLETE")
    print("=" * 70)
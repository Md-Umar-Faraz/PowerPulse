#!/usr/bin/env python3
"""
Model evaluation and comparison for PowerPulse.
Loads trained models and computes detailed evaluation metrics with horizon-specific features.
"""

import pandas as pd
import numpy as np
from pathlib import Path
import joblib
import json
from sklearn.metrics import mean_absolute_error, mean_squared_error


MODELS_DIR = Path(__file__).parent.parent / "ml" / "models"
FEATURES_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_features.csv"
SPLIT_METADATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "split_metadata.json"
MODEL_COMPARISON_PATH = Path(__file__).parent.parent / "data" / "processed" / "model_comparison.csv"
BASELINE_RESULTS_PATH = Path(__file__).parent.parent / "data" / "processed" / "baseline_results.csv"
EVALUATION_REPORT_PATH = Path(__file__).parent.parent / "data" / "processed" / "evaluation_report.json"


# Base feature columns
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


def load_data():
    """Load features, split metadata, and baseline results."""
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    with open(SPLIT_METADATA_PATH, 'r') as f:
        split_meta = json.load(f)
    baseline_df = pd.read_csv(BASELINE_RESULTS_PATH)
    return df, split_meta, baseline_df


def get_test_data(df, horizon, split_meta):
    """Get test data for a specific horizon using horizon-specific features."""
    boundaries = split_meta['boundaries']
    train_end = boundaries['train_count']
    val_end = train_end + boundaries['val_count']
    target_col = f'target_energy_kwh_{horizon}h'
    
    feature_cols = get_feature_cols_for_horizon(horizon)
    X_df = df[feature_cols].copy()
    y_series = df[target_col].copy()
    
    X_test_raw = X_df.iloc[val_end:]
    y_test_raw = y_series.iloc[val_end:]
    
    test_valid = X_test_raw.notna().all(axis=1) & y_test_raw.notna()
    
    return X_test_raw[test_valid], y_test_raw[test_valid]


def load_model(model_name: str, horizon: int):
    """Load trained model."""
    model_path = MODELS_DIR / f"{model_name}_horizon_{horizon}h.joblib"
    if not model_path.exists():
        raise FileNotFoundError(f"Model not found: {model_path}")
    return joblib.load(model_path)


def evaluate_model(model, X_test, y_test):
    """Evaluate model on test set."""
    y_pred = model.predict(X_test)
    mae = mean_absolute_error(y_test, y_pred)
    rmse = np.sqrt(mean_squared_error(y_test, y_pred))
    return mae, rmse, y_pred


def peak_hour_evaluation(df, split_meta, model, horizon, model_name):
    """Evaluate model on peak hours (17-21)."""
    boundaries = split_meta['boundaries']
    train_end = boundaries['train_count']
    val_end = train_end + boundaries['val_count']
    target_col = f'target_energy_kwh_{horizon}h'
    
    feature_cols = get_feature_cols_for_horizon(horizon)
    X_df = df[feature_cols].copy()
    y_series = df[target_col].copy()
    
    # Test set
    X_test_raw = X_df.iloc[val_end:]
    y_test_raw = y_series.iloc[val_end:]
    
    # Peak hours
    peak_mask = (X_test_raw.index.hour >= 17) & (X_test_raw.index.hour <= 21)
    X_peak = X_test_raw[peak_mask]
    y_peak = y_test_raw[peak_mask]
    
    # Valid samples
    valid = X_peak.notna().all(axis=1) & y_peak.notna()
    X_peak_valid = X_peak[valid]
    y_peak_valid = y_peak[valid]
    
    if len(X_peak_valid) == 0:
        return np.nan, np.nan, 0
    
    y_pred = model.predict(X_peak_valid)
    mae = mean_absolute_error(y_peak_valid, y_pred)
    rmse = np.sqrt(mean_squared_error(y_peak_valid, y_pred))
    
    return mae, rmse, len(X_peak_valid)


def main():
    print("=" * 70)
    print("POWERPULSE MODEL EVALUATION (HORIZON-SPECIFIC FEATURES)")
    print("=" * 70)
    
    df, split_meta, baseline_df = load_data()
    
    # Load existing comparison
    if MODEL_COMPARISON_PATH.exists():
        comp_df = pd.read_csv(MODEL_COMPARISON_PATH)
    else:
        comp_df = pd.DataFrame()
    
    models_to_eval = ['RandomForest', 'GradientBoosting']
    horizons = range(1, 25)
    
    results = []
    
    for model_name in models_to_eval:
        print(f"\nEvaluating {model_name}...")
        
        for horizon in horizons:
            try:
                model = load_model(model_name, horizon)
                X_test, y_test = get_test_data(df, horizon, split_meta)
                
                if len(X_test) == 0:
                    print(f"  Horizon {horizon}h: No test data")
                    continue
                
                # Overall test metrics
                test_mae, test_rmse, y_pred = evaluate_model(model, X_test, y_test)
                
                # Peak hour metrics
                peak_mae, peak_rmse, peak_n = peak_hour_evaluation(df, split_meta, model, horizon, model_name)
                
                # Get validation metrics from model metadata (preferred) or existing comparison
                meta_path = MODELS_DIR / f"{model_name}_horizon_{horizon}h_meta.json"
                if meta_path.exists():
                    with open(meta_path, 'r') as mf:
                        m_meta = json.load(mf)
                    val_mae = m_meta.get('val_mae', np.nan)
                    val_rmse = m_meta.get('val_rmse', np.nan)
                    val_samples = int(m_meta.get('val_samples', 0))
                else:
                    val_row = comp_df[(comp_df['model'] == model_name) & (comp_df['horizon'] == f'{horizon}h')]
                    if len(val_row) > 0:
                        val_mae = val_row['val_mae'].values[0]
                        val_rmse = val_row['val_rmse'].values[0]
                        val_samples = int(val_row['val_samples'].values[0])
                    else:
                        val_mae = val_rmse = val_samples = np.nan
                
                results.append({
                    'model': model_name,
                    'horizon': f'{horizon}h',
                    'val_mae': val_mae,
                    'val_rmse': val_rmse,
                    'val_samples': val_samples,
                    'test_mae': test_mae,
                    'test_rmse': test_rmse,
                    'test_samples': len(y_test),
                    'peak_mae': peak_mae,
                    'peak_rmse': peak_rmse,
                    'peak_samples': peak_n
                })
                
                print(f"  Horizon {horizon:2d}h: Test MAE={test_mae:.4f}, RMSE={test_rmse:.4f} | "
                      f"Peak MAE={peak_mae:.4f}, RMSE={peak_rmse:.4f} ({peak_n} samples)")
                
            except Exception as e:
                print(f"  Horizon {horizon}h: ERROR - {e}")
    
    # Create comprehensive results DataFrame
    eval_df = pd.DataFrame(results)
    
    # Merge with baseline
    if len(baseline_df) > 0:
        baseline_df = baseline_df.rename(columns={'test_mae': 'baseline_test_mae', 'test_rmse': 'baseline_test_rmse'})
        eval_df = eval_df.merge(baseline_df[['horizon', 'baseline_test_mae', 'baseline_test_rmse']], on='horizon', how='left')
        eval_df['improvement_mae_pct'] = (eval_df['baseline_test_mae'] - eval_df['test_mae']) / eval_df['baseline_test_mae'] * 100
        eval_df['improvement_rmse_pct'] = (eval_df['baseline_test_rmse'] - eval_df['test_rmse']) / eval_df['baseline_test_rmse'] * 100
    
    # Save detailed evaluation
    eval_df.to_csv(MODEL_COMPARISON_PATH, index=False)
    print(f"\nDetailed evaluation saved to {MODEL_COMPARISON_PATH}")
    
    # Generate summary report
    report = {
        'models_evaluated': models_to_eval,
        'horizons': list(horizons),
        'summary': {}
    }
    
    for model_name in models_to_eval:
        mdf = eval_df[eval_df['model'] == model_name]
        report['summary'][model_name] = {
            'overall_test_mae': float(mdf['test_mae'].mean()),
            'overall_test_rmse': float(mdf['test_rmse'].mean()),
            'overall_val_mae': float(mdf['val_mae'].mean()),
            'overall_val_rmse': float(mdf['val_rmse'].mean()),
            'peak_test_mae': float(mdf['peak_mae'].mean()),
            'peak_test_rmse': float(mdf['peak_rmse'].mean()),
            'avg_improvement_mae_pct': float(mdf['improvement_mae_pct'].mean()) if 'improvement_mae_pct' in mdf.columns else None,
            'avg_improvement_rmse_pct': float(mdf['improvement_rmse_pct'].mean()) if 'improvement_rmse_pct' in mdf.columns else None
        }
        print(f"\n{model_name} Summary:")
        print(f"  Overall Test MAE: {report['summary'][model_name]['overall_test_mae']:.4f}")
        print(f"  Overall Test RMSE: {report['summary'][model_name]['overall_test_rmse']:.4f}")
        print(f"  Peak Test MAE: {report['summary'][model_name]['peak_test_mae']:.4f}")
        print(f"  Peak Test RMSE: {report['summary'][model_name]['peak_test_rmse']:.4f}")
        if report['summary'][model_name]['avg_improvement_mae_pct']:
            print(f"  Avg MAE improvement vs baseline: {report['summary'][model_name]['avg_improvement_mae_pct']:.1f}%")
            print(f"  Avg RMSE improvement vs baseline: {report['summary'][model_name]['avg_improvement_rmse_pct']:.1f}%")
    
    # Select best model based on validation MAE
    rf_val = report['summary']['RandomForest']['overall_val_mae']
    gb_val = report['summary']['GradientBoosting']['overall_val_mae']
    
    if rf_val < gb_val:
        best_model = 'RandomForest'
    else:
        best_model = 'GradientBoosting'
    
    report['selected_model'] = best_model
    report['selection_criteria'] = 'Lowest overall validation MAE'
    
    print(f"\n{'='*70}")
    print(f"SELECTED MODEL: {best_model} (Val MAE: {min(rf_val, gb_val):.4f})")
    print(f"{'='*70}")
    
    # Save report
    with open(EVALUATION_REPORT_PATH, 'w') as f:
        json.dump(report, f, indent=2)
    
    print(f"\nEvaluation report saved to {EVALUATION_REPORT_PATH}")
    
    return eval_df, report


if __name__ == "__main__":
    main()
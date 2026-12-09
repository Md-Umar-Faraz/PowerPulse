#!/usr/bin/env python3
"""
Prediction script for PowerPulse.
Generates 24-hour forecast using the selected model with horizon-specific features.
"""

import pandas as pd
import numpy as np
from pathlib import Path
import joblib
import json
import argparse
from datetime import datetime


MODELS_DIR = Path(__file__).parent.parent / "ml" / "models"
FEATURES_DATA_PATH = Path(__file__).parent.parent / "data" / "processed" / "hourly_features.csv"
EVALUATION_REPORT_PATH = Path(__file__).parent.parent / "data" / "processed" / "evaluation_report.json"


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


def load_latest_features():
    """Load the most recent features from the processed dataset."""
    df = pd.read_csv(FEATURES_DATA_PATH, index_col=0, parse_dates=True)
    return df


def prepare_features_for_forecast(df: pd.DataFrame, forecast_origin: pd.Timestamp = None):
    """
    Prepare features for forecasting at a given origin.
    
    If forecast_origin is None, uses the last available row in the dataset.
    Returns feature vectors for each horizon.
    """
    if forecast_origin is None:
        # Use last row with valid base features
        valid_rows = df[BASE_FEATURE_COLS].notna().all(axis=1)
        last_valid_idx = df[valid_rows].index[-1]
        forecast_origin = last_valid_idx
    
    if forecast_origin not in df.index:
        raise ValueError(f"Forecast origin {forecast_origin} not in dataset")
    
    # Get base features for this timestamp
    X_base = df.loc[forecast_origin, BASE_FEATURE_COLS]
    
    # Check for NaN in base features
    if X_base.isna().any():
        nan_cols = X_base.index[X_base.isna()].tolist()
        raise ValueError(f"NaN base features at {forecast_origin}: {nan_cols}")
    
    # Build feature vectors for each horizon
    feature_vectors = {}
    for h in range(1, 25):
        cal_cols = get_calendar_feature_cols(h)
        X_cal = df.loc[forecast_origin, cal_cols]
        
        if X_cal.isna().any():
            nan_cols = X_cal.index[X_cal.isna()].tolist()
            raise ValueError(f"NaN calendar features for horizon {h}h at {forecast_origin}: {nan_cols}")
        
        # Combine base + calendar features as DataFrame with feature names
        X_combined = pd.concat([X_base, X_cal])
        feature_vectors[h] = X_combined.to_frame().T
    
    return feature_vectors, forecast_origin


def load_model(model_name: str, horizon: int):
    """Load trained model."""
    model_path = MODELS_DIR / f"{model_name}_horizon_{horizon}h.joblib"
    if not model_path.exists():
        raise FileNotFoundError(f"Model not found: {model_path}")
    return joblib.load(model_path)


def load_selected_model():
    """Load the selected model from evaluation report."""
    with open(EVALUATION_REPORT_PATH, 'r') as f:
        report = json.load(f)
    
    selected = report['selected_model']
    return selected


def generate_24h_forecast(model_name: str = None, forecast_origin: pd.Timestamp = None):
    """
    Generate 24-hour forecast using the specified model.
    
    Returns DataFrame with predictions for each horizon.
    """
    if model_name is None:
        model_name = load_selected_model()
    
    print(f"Generating 24-hour forecast using {model_name}...")
    
    df = load_latest_features()
    feature_vectors, origin = prepare_features_for_forecast(df, forecast_origin)
    
    print(f"Forecast origin: {origin}")
    print(f"Base features shape: {feature_vectors[1].shape}")
    
    predictions = {}
    
    for h in range(1, 25):
        model = load_model(model_name, h)
        X_h = feature_vectors[h]
        pred = model.predict(X_h)[0]
        predictions[h] = pred
    
    # Create result DataFrame
    forecast_times = [origin + pd.Timedelta(hours=h) for h in range(1, 25)]
    
    result = pd.DataFrame({
        'forecast_origin': origin,
        'target_hour': forecast_times,
        'horizon': [f'{h}h' for h in range(1, 25)],
        'predicted_energy_kwh': [predictions[h] for h in range(1, 25)],
        'model': model_name
    })
    
    return result


def save_forecast(forecast_df: pd.DataFrame, output_path: Path = None):
    """Save forecast to CSV."""
    if output_path is None:
        output_path = MODELS_DIR.parent.parent / "data" / "processed" / "forecast_24h.csv"
    
    output_path.parent.mkdir(parents=True, exist_ok=True)
    forecast_df.to_csv(output_path, index=False)
    print(f"Forecast saved to {output_path}")
    return output_path


def main():
    parser = argparse.ArgumentParser(description='Generate 24-hour electricity consumption forecast')
    parser.add_argument('--model', choices=['RandomForest', 'GradientBoosting', 'auto'], 
                        default='auto', help='Model to use for forecasting')
    parser.add_argument('--origin', type=str, help='Forecast origin timestamp (ISO format)')
    parser.add_argument('--output', type=str, help='Output CSV path')
    
    args = parser.parse_args()
    
    print("=" * 70)
    print("POWERPULSE 24-HOUR FORECAST GENERATION")
    print("=" * 70)
    
    model_name = None if args.model == 'auto' else args.model
    forecast_origin = pd.Timestamp(args.origin) if args.origin else None
    output_path = Path(args.output) if args.output else None
    
    forecast = generate_24h_forecast(model_name, forecast_origin)
    
    print("\n24-Hour Forecast:")
    print(forecast.to_string(index=False))
    
    save_forecast(forecast, output_path)
    
    print("\n" + "=" * 70)
    print("FORECAST GENERATION COMPLETE")
    print("=" * 70)
    print("NOTE: This is an offline prototype using historical data.")
    print("Real-time forecasting would require live data ingestion.")


if __name__ == "__main__":
    main()
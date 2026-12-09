import pandas as pd
import numpy as np

df = pd.read_csv('data/processed/hourly_features.csv', index_col=0, parse_dates=True)

# Check lag_1h vs energy_kwh
print('lag_1h vs energy_kwh (first 10 valid):')
valid = df[df['energy_kwh'].notna()].head(10)
print(valid[['energy_kwh', 'lag_1h']].to_string())
print()

# Check NaN alignment
print('Rows where energy_kwh is NaN:')
nan_rows = df[df['energy_kwh'].isna()]
print('  Count:', len(nan_rows))
print('  lag_1h NaN count:', nan_rows['lag_1h'].isna().sum())
print()

# Check calendar alignment
print('Calendar alignment check (first 5 rows with valid target):')
count = 0
for ts in df.index:
    row = df.loc[ts]
    if pd.notna(row['target_energy_kwh']):
        target_ts = ts + pd.Timedelta(hours=1)
        h = row['hour']
        th = target_ts.hour
        print('  {}: hour={}, target_hour={}, match={}'.format(ts, h, th, h == th))
        count += 1
        if count >= 5:
            break

# Check lag_24h alignment
print()
print('lag_24h alignment check:')
t = pd.Timestamp('2006-12-17 18:00:00')
print('Row at', t)
print('  energy_kwh =', df.loc[t, 'energy_kwh'])
print('  target_energy_kwh =', df.loc[t, 'target_energy_kwh'])
print('  lag_1h =', df.loc[t, 'lag_1h'])
print('  lag_24h =', df.loc[t, 'lag_24h'])
print('  lag_48h =', df.loc[t, 'lag_48h'])
print('  lag_168h =', df.loc[t, 'lag_168h'])
target_hour = t + pd.Timedelta(hours=1)
print('Target hour:', target_hour)
same_hour_prev_day = target_hour - pd.Timedelta(days=1)
print('Same hour prev day:', same_hour_prev_day)
print('Energy at T-23:', df.loc[t - pd.Timedelta(hours=23), 'energy_kwh'])

# Check multi-horizon targets
print()
print('Multi-horizon targets (first 5 rows):')
horizon_cols = ['target_energy_kwh_1h', 'target_energy_kwh_6h', 'target_energy_kwh_12h', 'target_energy_kwh_24h']
print(df[horizon_cols].head(10).to_string())
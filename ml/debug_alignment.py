import pandas as pd
import numpy as np

df = pd.read_csv('data/processed/hourly_features.csv', index_col=0, parse_dates=True)

# Check lag_1h alignment
print('lag_1h vs energy_kwh shift(1):')
lag1 = df['lag_1h'].dropna()
energy = df['energy_kwh'].dropna()
aligned_lag1 = lag1.shift(1)
common = aligned_lag1.dropna().index.intersection(energy.dropna().index)
print('Common indices:', len(common))
if len(common) > 0:
    matches = (aligned_lag1.loc[common] == energy.loc[common]).all()
    print('All match:', matches)
    if not matches:
        for idx in list(common)[:5]:
            print('  {}: lag1_shifted={:.6f}, energy={:.6f}'.format(idx, aligned_lag1.loc[idx], energy.loc[idx]))

# Check a specific row
t = pd.Timestamp('2006-12-17 18:00:00')
print()
print('Row at', t)
print('  energy_kwh =', df.loc[t, 'energy_kwh'])
print('  lag_1h =', df.loc[t, 'lag_1h'])
print('  energy_kwh at T-1 =', df.loc[t - pd.Timedelta(hours=1), 'energy_kwh'])
print('  target_energy_kwh_1h =', df.loc[t, 'target_energy_kwh_1h'])
print('  target_energy_kwh_24h =', df.loc[t, 'target_energy_kwh_24h'])

# Check target alignment
print()
print('Target alignment check:')
print('target_energy_kwh_1h at T should = energy_kwh at T')
t2 = pd.Timestamp('2006-12-16 18:00:00')
print('At', t2)
print('  energy_kwh =', df.loc[t2, 'energy_kwh'])
print('  target_energy_kwh_1h =', df.loc[t2, 'target_energy_kwh_1h'])

# Check rolling
print()
print('Rolling mean check at', t)
window = df.loc[t - pd.Timedelta(hours=24):t - pd.Timedelta(hours=1), 'energy_kwh']
print('Window (T-24 to T-1) mean:', window.mean())
print('rolling_mean_24h:', df.loc[t, 'rolling_mean_24h'])
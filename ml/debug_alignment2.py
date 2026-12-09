import pandas as pd
import numpy as np

df = pd.read_csv('data/processed/hourly_features.csv', index_col=0, parse_dates=True)

# Check target_energy_kwh_6h alignment
print('Multi-horizon target alignment:')
for h in [1, 6, 12, 24]:
    col = 'target_energy_kwh_{}h'.format(h)
    target = df[col].dropna()
    energy = df['energy_kwh'].dropna()
    aligned = target.shift(h - 1)
    common = aligned.dropna().index.intersection(energy.index)
    matches = (aligned.loc[common] == energy.loc[common]).all()
    print('  Horizon {}h: common={}, match={}'.format(h, len(common), matches))
    if not matches and len(common) > 0:
        for idx in list(common)[:3]:
            print('    {}: target_shifted={:.6f}, energy={:.6f}'.format(idx, aligned.loc[idx], energy.loc[idx]))

# Check lag_24h
print()
print('lag_24h alignment:')
lag24 = df['lag_24h'].dropna()
energy = df['energy_kwh'].dropna()
aligned = lag24.shift(-24)
common = aligned.dropna().index.intersection(energy.index)
matches = (aligned.loc[common] == energy.loc[common]).all()
print('  common={}, match={}'.format(len(common), matches))
if not matches and len(common) > 0:
    for idx in list(common)[:3]:
        print('    {}: lag24_shifted={:.6f}, energy={:.6f}'.format(idx, aligned.loc[idx], energy.loc[idx]))

# Check invalid hours lag_1h
print()
print('Invalid hours lag_1h:')
invalid = df[~df['is_valid']]
print('  Invalid hours:', len(invalid))
print('  Invalid hours with NaN lag_1h:', invalid['lag_1h'].isna().sum())
print('  Invalid hours with valid lag_1h:', invalid['lag_1h'].notna().sum())

valid_lag1_invalid = invalid[invalid['lag_1h'].notna()]
if len(valid_lag1_invalid) > 0:
    print('  Examples:')
    for idx in valid_lag1_invalid.index[:5]:
        e = df.loc[idx, 'energy_kwh']
        l = df.loc[idx, 'lag_1h']
        iv = df.loc[idx, 'is_valid']
        print('    {}: energy_kwh={}, lag_1h={}, is_valid={}'.format(idx, e, l, iv))

# Check target at invalid hours
print()
print('Target at invalid hours:')
for idx in invalid.index[:5]:
    t1 = df.loc[idx, 'target_energy_kwh']
    t6 = df.loc[idx, 'target_energy_kwh_6h']
    t24 = df.loc[idx, 'target_energy_kwh_24h']
    print('  {}: target_1h={}, target_6h={}, target_24h={}'.format(idx, t1, t6, t24))
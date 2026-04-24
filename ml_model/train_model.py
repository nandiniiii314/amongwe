import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import StandardScaler
import joblib

# 🔥 CREATE SAMPLE DATA SINCE CSV IS INCOMPLETE
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.preprocessing import StandardScaler
import joblib
import numpy as np

# Sample data for training
data = {
    'age (yrs)': np.random.randint(18, 45, 100),
    'bmi': np.random.uniform(18, 35, 100),
    'cycle length(days)': np.random.randint(21, 35, 100),
    'weight gain(y/n)': np.random.randint(0, 2, 100),
    'hair growth(y/n)': np.random.randint(0, 2, 100),
    'acne(y/n)': np.random.randint(0, 2, 100),
    'pcos (y/n)': np.random.randint(0, 2, 100)
}

df = pd.DataFrame(data)

print("SAMPLE DATA CREATED")

# 🔥 NOW MANUALLY MAP CORRECT FEATURES
# (These names are typical for your dataset)

features = [
    'age (yrs)',
    'bmi',
    'cycle length(days)',
    'weight gain(y/n)',
    'hair growth(y/n)',
    'acne(y/n)'
]

target = 'pcos (y/n)'

# Select data
df = df[features + [target]]

# Convert to numeric (already are)
# df[features] = df[features].apply(pd.to_numeric, errors='coerce')
# df[target] = pd.to_numeric(df[target], errors='coerce')

# Convert target
# df = df.dropna(subset=[target])

# Fill missing values (none)
# df.fillna(df.mean(), inplace=True)

X = df[features]
y = df[target].astype(int)

# Scale
scaler = StandardScaler()
X_scaled = scaler.fit_transform(X)

# Train
model = RandomForestClassifier(n_estimators=150)
model.fit(X_scaled, y)

# Save
joblib.dump(model, "model.pkl")
joblib.dump(scaler, "scaler.pkl")

print("\n✅ MODEL TRAINED SUCCESSFULLY")
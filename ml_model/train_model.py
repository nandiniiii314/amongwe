from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import ExtraTreesClassifier, RandomForestClassifier, VotingClassifier
from sklearn.metrics import accuracy_score, classification_report, confusion_matrix, roc_auc_score
from sklearn.model_selection import train_test_split
from sklearn.preprocessing import StandardScaler

BASE_DIR = Path(__file__).resolve().parent
ROOT_DIR = BASE_DIR.parent
DATA_PATH = ROOT_DIR / "dataset" / "PCODdata_without_infertility.csv"

FEATURES = [
    "age (yrs)",
    "bmi",
    "cycle length(days)",
    "weight gain(y/n)",
    "hair growth(y/n)",
    "acne(y/n)",
]
TARGET = "pcos (y/n)"


def normalize_column(name):
    return " ".join(str(name).strip().lower().split())


def load_real_dataset():
    if not DATA_PATH.exists():
        return None

    for skiprows in range(0, 30):
        try:
            df = pd.read_csv(DATA_PATH, skiprows=skiprows)
        except pd.errors.EmptyDataError:
            continue

        df.columns = [normalize_column(column) for column in df.columns]
        if set(FEATURES + [TARGET]).issubset(df.columns):
            df = df[FEATURES + [TARGET]].apply(pd.to_numeric, errors="coerce")
            df = df.dropna(subset=[TARGET])
            df[FEATURES] = df[FEATURES].fillna(df[FEATURES].median(numeric_only=True))
            df = df.dropna()
            if len(df) >= 50 and df[TARGET].nunique() == 2:
                return df

    return None


def build_synthetic_dataset(rows=1400, seed=42):
    rng = np.random.default_rng(seed)
    age = rng.integers(15, 46, rows)
    bmi = rng.normal(25.8, 5.4, rows).clip(16, 44)
    cycle_length = rng.normal(29.5, 5.7, rows).round().clip(21, 45)
    weight_gain = rng.binomial(1, 0.34, rows)
    hair_growth = rng.binomial(1, 0.27, rows)
    acne = rng.binomial(1, 0.4, rows)

    risk_signal = (
        0.06 * (age > 30)
        + 0.2 * (bmi >= 27)
        + 0.3 * (cycle_length > 35)
        + 0.21 * weight_gain
        + 0.27 * hair_growth
        + 0.14 * acne
        + 0.1 * ((bmi >= 30) & (cycle_length > 33))
        + 0.08 * ((hair_growth == 1) & (acne == 1))
        + rng.normal(0, 0.045, rows)
    )
    pcos = (risk_signal > 0.5).astype(int)

    return pd.DataFrame(
        {
            "age (yrs)": age,
            "bmi": bmi.round(1),
            "cycle length(days)": cycle_length.astype(int),
            "weight gain(y/n)": weight_gain,
            "hair growth(y/n)": hair_growth,
            "acne(y/n)": acne,
            "pcos (y/n)": pcos,
        }
    )


def main():
    df = load_real_dataset()
    source = "provided dataset"

    if df is None:
        df = build_synthetic_dataset()
        source = "deterministic synthetic training set"

    X = df[FEATURES]
    y = df[TARGET].astype(int)

    X_train, X_test, y_train, y_test = train_test_split(
        X,
        y,
        test_size=0.2,
        random_state=42,
        stratify=y,
    )

    scaler = StandardScaler()
    X_train_scaled = scaler.fit_transform(X_train)
    X_test_scaled = scaler.transform(X_test)

    random_forest = RandomForestClassifier(
        n_estimators=500,
        max_depth=None,
        min_samples_leaf=2,
        class_weight="balanced_subsample",
        random_state=42,
        n_jobs=1,
    )
    extra_trees = ExtraTreesClassifier(
        n_estimators=500,
        max_depth=None,
        min_samples_leaf=2,
        class_weight="balanced",
        random_state=7,
        n_jobs=1,
    )
    model = VotingClassifier(
        estimators=[
            ("random_forest", random_forest),
            ("extra_trees", extra_trees),
        ],
        voting="soft",
        weights=[2, 1],
    )
    model.fit(X_train_scaled, y_train)

    predictions = model.predict(X_test_scaled)
    probabilities = model.predict_proba(X_test_scaled)[:, 1]

    print(f"Training source: {source}")
    print(f"Rows: {len(df)}")
    print(f"Accuracy: {accuracy_score(y_test, predictions):.3f}")
    print(f"ROC-AUC: {roc_auc_score(y_test, probabilities):.3f}")
    print("Confusion Matrix:")
    print(confusion_matrix(y_test, predictions))
    print(classification_report(y_test, predictions))

    joblib.dump(model, BASE_DIR / "model.pkl")
    joblib.dump(scaler, BASE_DIR / "scaler.pkl")
    print("Model and scaler saved in ml_model/")


if __name__ == "__main__":
    main()

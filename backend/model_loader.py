from pathlib import Path

import joblib

BASE_DIR = Path(__file__).resolve().parent
MODEL_DIR = BASE_DIR.parent / "ml_model"

model = joblib.load(MODEL_DIR / "model.pkl")
scaler = joblib.load(MODEL_DIR / "scaler.pkl")

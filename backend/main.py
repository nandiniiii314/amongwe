from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel
import numpy as np
from model_loader import model, scaler

app = FastAPI()

# Static files
app.mount("/static", StaticFiles(directory="static"), name="static")
templates = Jinja2Templates(directory="templates")

# Home route
@app.get("/", response_class=HTMLResponse)
def home(request: Request):
    return templates.TemplateResponse("index.html", {"request": request})

# 🔥 MATCH ML FEATURES EXACTLY
class UserData(BaseModel):
    age: float
    bmi: float
    cycle_length: float
    weight_gain: float
    hair_growth: float
    acne: float

# Prediction
@app.post("/predict")
def predict(data: UserData):
    values = np.array([[
        data.age,
        data.bmi,
        data.cycle_length,
        data.weight_gain,
        data.hair_growth,
        data.acne
    ]])

    values = scaler.transform(values)

    prob = model.predict_proba(values)[0][1] * 100

    if prob < 30:
        category = "Low Risk"
        color = "#22c55e"
        tips = ["Maintain healthy diet", "Exercise regularly"]
    elif prob < 70:
        category = "Medium Risk"
        color = "#f59e0b"
        tips = ["Reduce stress", "Track cycles"]
    else:
        category = "High Risk"
        color = "#ef4444"
        tips = ["Consult doctor", "Lifestyle changes"]

    return {
        "risk_score": round(prob,2),
        "category": category,
        "color": color,
        "tips": tips
    }
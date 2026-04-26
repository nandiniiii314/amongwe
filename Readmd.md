# CycleAI - Smart Period Tracking and PCOD Risk Prediction

CycleAI helps users track menstrual cycle dates, estimate the next period, calculate BMI, and run a PCOD risk prediction from basic health inputs.

## Features

- Welcome/login page before the dashboard
- Name, email, and password setup with basic password strength validation
- Mobile number saved in the user profile record
- SQLite-backed cycle history
- Period tracker with next-period prediction
- Random cycle thoughts pop-up in the tracker
- BMI calculator inside the PCOD predictor
- PCOD risk score powered by a scikit-learn model
- In-app cycle messages with optional Gemini AI generation
- Browser reminders while the app is open
- Symptom and mood logging
- Calendar view for saved and predicted period dates
- Profile defaults for height, weight, average cycle, and reminders
- PDF report export for cycle and symptom history

## Tech Stack

- Backend: FastAPI
- Frontend: HTML, CSS, JavaScript
- Database: SQLite
- ML: scikit-learn, pandas, numpy, joblib

## Setup

```bash
pip install -r requirements.txt
python ml_model/train_model.py
```

## Run

From the project root:

```bash
uvicorn backend.main:app --reload
```

Then open:

```text
http://127.0.0.1:8000
```

Local SQLite data is stored in `backend/data/cycleai.sqlite3` and is ignored by Git.

## Optional Gemini Setup

Edit the local `.env` file in the project root:

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash
```

`.env` is ignored by Git. Without a Gemini key, CycleAI still shows local non-AI cycle messages.

You can also create an ignored folder named `gemini_api_key` and put either:

```text
gemini_api_key/.env
```

with `GEMINI_API_KEY=...`, or:

```text
gemini_api_key/GEMINI_API_KEY.txt
```

with only the key text inside.

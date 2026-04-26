from pathlib import Path
import hashlib
import json
import os
import re
import sqlite3
from urllib import error, request

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
import pandas as pd
from pydantic import BaseModel

try:
    from dotenv import load_dotenv
except ImportError:
    load_dotenv = None

try:
    from .model_loader import model, scaler
except ImportError:
    from model_loader import model, scaler

app = FastAPI()

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
DB_PATH = DATA_DIR / "cycleai.sqlite3"
if load_dotenv:
    load_dotenv(BASE_DIR.parent / ".env")
    load_dotenv(BASE_DIR.parent / "gemini_api_key" / ".env")
FEATURE_NAMES = [
    "age (yrs)",
    "bmi",
    "cycle length(days)",
    "weight gain(y/n)",
    "hair growth(y/n)",
    "acne(y/n)",
]


def get_db():
    DATA_DIR.mkdir(exist_ok=True)
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    return connection


def get_gemini_api_key():
    env_key = os.getenv("GEMINI_API_KEY")
    if env_key:
        return env_key

    key_file = BASE_DIR.parent / "gemini_api_key" / "GEMINI_API_KEY.txt"
    if key_file.exists():
        return key_file.read_text(encoding="utf-8").strip()

    return None


def get_resend_api_key():
    return (os.getenv("RESEND_API_KEY") or "").strip() or None


def get_email_sender():
    return (os.getenv("EMAIL_FROM") or "").strip() or None


def get_app_base_url():
    return (os.getenv("APP_BASE_URL") or "http://127.0.0.1:8000").strip()


def is_email_enabled():
    return bool(get_resend_api_key() and get_email_sender())


def send_email_via_resend(to_email, subject, html):
    api_key = get_resend_api_key()
    sender = get_email_sender()
    if not api_key or not sender:
        return {"sent": False, "reason": "not_configured"}

    payload = json.dumps(
        {
            "from": sender,
            "to": [to_email],
            "subject": subject,
            "html": html,
        }
    ).encode("utf-8")
    req = request.Request(
        "https://api.resend.com/emails",
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        },
        method="POST",
    )

    try:
        with request.urlopen(req, timeout=15) as response:
            raw = response.read().decode("utf-8")
            data = json.loads(raw) if raw else {}
            return {"sent": True, "id": data.get("id")}
    except error.HTTPError as exc:
        detail = exc.read().decode("utf-8", "replace")
        return {"sent": False, "reason": f"http_{exc.code}", "detail": detail}
    except Exception as exc:
        return {"sent": False, "reason": "request_failed", "detail": str(exc)}


def build_welcome_email(name):
    app_url = get_app_base_url()
    safe_name = name or "there"
    return f"""
    <div style="font-family: Arial, sans-serif; color: #2b1c28; line-height: 1.6;">
        <h2 style="margin-bottom: 8px;">Welcome to Samatva Cycle</h2>
        <p>Hi {safe_name},</p>
        <p>Your account is ready. You can start tracking periods, symptoms, and cycle patterns in one place.</p>
        <p>
            <a href="{app_url}" style="display: inline-block; padding: 10px 16px; background: #a24168; color: #ffffff; text-decoration: none; border-radius: 8px;">
                Open Samatva Cycle
            </a>
        </p>
        <p style="color: #5f4b57;">This message was sent from Samatva Cycle.</p>
    </div>
    """


def init_db():
    with get_db() as db:
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS users (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                display_name TEXT NOT NULL,
                email TEXT,
                mobile TEXT,
                password_hash TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
            """
        )
        columns = {row["name"] for row in db.execute("PRAGMA table_info(users)").fetchall()}
        if "title" in columns:
            email_expr = "email" if "email" in columns else "NULL"
            mobile_expr = "mobile" if "mobile" in columns else "NULL"
            password_expr = "password_hash" if "password_hash" in columns else "NULL"
            created_expr = "created_at" if "created_at" in columns else "CURRENT_TIMESTAMP"
            db.execute(
                """
                CREATE TABLE users_new (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    display_name TEXT NOT NULL,
                    email TEXT,
                    mobile TEXT,
                    password_hash TEXT,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """
            )
            db.execute(
                f"""
                INSERT INTO users_new (id, display_name, email, mobile, password_hash, created_at)
                SELECT id, display_name, {email_expr}, {mobile_expr}, {password_expr}, {created_expr}
                FROM users
                """
            )
            db.execute("DROP TABLE users")
            db.execute("ALTER TABLE users_new RENAME TO users")
            columns = {row["name"] for row in db.execute("PRAGMA table_info(users)").fetchall()}
        if "email" not in columns:
            db.execute("ALTER TABLE users ADD COLUMN email TEXT")
        if "mobile" not in columns:
            db.execute("ALTER TABLE users ADD COLUMN mobile TEXT")
        if "password_hash" not in columns:
            db.execute("ALTER TABLE users ADD COLUMN password_hash TEXT")
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS cycle_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                last_period_date TEXT NOT NULL,
                cycle_length INTEGER NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id)
            )
            """
        )
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS user_profiles (
                user_id INTEGER PRIMARY KEY,
                height_cm REAL,
                weight_kg REAL,
                average_cycle_length INTEGER DEFAULT 28,
                reminder_days_before INTEGER DEFAULT 3,
                browser_notifications INTEGER DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id)
            )
            """
        )
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS symptom_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                entry_date TEXT NOT NULL,
                flow TEXT,
                mood TEXT,
                cramps INTEGER DEFAULT 0,
                headache INTEGER DEFAULT 0,
                acne INTEGER DEFAULT 0,
                cravings INTEGER DEFAULT 0,
                sleep_quality INTEGER,
                notes TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (user_id) REFERENCES users(id)
            )
            """
        )


@app.on_event("startup")
def startup():
    init_db()


app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")
templates = Jinja2Templates(directory=BASE_DIR / "templates")
init_db()


@app.get("/", response_class=HTMLResponse)
def home(request: Request):
    return templates.TemplateResponse("index.html", {"request": request})


class LoginData(BaseModel):
    display_name: str
    email: str
    mobile: str
    password: str


class CycleEntry(BaseModel):
    user_id: int
    last_period_date: str
    cycle_length: int


class ProfileData(BaseModel):
    user_id: int
    height_cm: float | None = None
    weight_kg: float | None = None
    average_cycle_length: int = 28
    reminder_days_before: int = 3
    browser_notifications: bool = False


class SymptomEntry(BaseModel):
    user_id: int
    entry_date: str
    flow: str | None = None
    mood: str | None = None
    cramps: int = 0
    headache: int = 0
    acne: int = 0
    cravings: int = 0
    sleep_quality: int | None = None
    notes: str | None = None


class MessageRequest(BaseModel):
    user_id: int
    cycle_day: int | None = None
    days_until: int | None = None
    pcod_category: str | None = None


class QuestionRequest(BaseModel):
    user_id: int
    question: str
    history: list[dict[str, str]] = []


class EmailReportRequest(BaseModel):
    user_id: int
    email: str | None = None


class UserData(BaseModel):
    age: float
    bmi: float
    cycle_length: float
    weight_gain: float
    hair_growth: float
    acne: float


def get_cycle_and_symptom_context(user_id: int):
    with get_db() as db:
        user = db.execute(
            "SELECT id, display_name, email, mobile FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        cycles = db.execute(
            """
            SELECT last_period_date, cycle_length, created_at
            FROM cycle_entries
            WHERE user_id = ?
            ORDER BY created_at DESC, id DESC
            LIMIT 6
            """,
            (user_id,),
        ).fetchall()
        symptoms = db.execute(
            """
            SELECT entry_date, flow, mood, cramps, headache, acne, cravings, sleep_quality, notes
            FROM symptom_entries
            WHERE user_id = ?
            ORDER BY entry_date DESC, id DESC
            LIMIT 10
            """,
            (user_id,),
        ).fetchall()

    return user, [dict(row) for row in cycles], [dict(row) for row in symptoms]


def build_data_snapshot(user, cycles, symptoms):
    cycle_lines = [
        f"{row['last_period_date']} | {row['cycle_length']}-day cycle"
        for row in cycles
    ] or ["No cycle entries yet."]
    symptom_lines = []
    for row in symptoms:
        tags = ", ".join(
            item for item in [
                row["flow"],
                row["mood"],
                "cramps" if row["cramps"] else "",
                "headache" if row["headache"] else "",
                "acne" if row["acne"] else "",
                "cravings" if row["cravings"] else "",
                f"sleep {row['sleep_quality']}/5" if row["sleep_quality"] else "",
            ] if item
        )
        symptom_lines.append(f"{row['entry_date']} | {tags or 'logged'} | {row['notes'] or ''}")
    if not symptom_lines:
        symptom_lines = ["No symptom entries yet."]

    return (
        f"User: {user['display_name']}\n"
        f"Recent cycles:\n- " + "\n- ".join(cycle_lines) + "\n"
        f"Recent symptoms:\n- " + "\n- ".join(symptom_lines)
    )


def local_gemini_insight_fallback(cycles, symptoms):
    cycle_lengths = [int(item["cycle_length"]) for item in cycles]
    average_cycle = round(sum(cycle_lengths) / len(cycle_lengths)) if cycle_lengths else None
    moods = [item["mood"] for item in symptoms if item.get("mood")]
    notable_mood = moods[0] if moods else "No mood pattern logged yet"
    symptom_count = len(symptoms)

    insight = (
        f"You have {len(cycles)} saved cycle entries"
        + (f" with an average cycle length of about {average_cycle} days." if average_cycle else ".")
    )
    pattern = (
        f"Recent logs show {symptom_count} symptom entries. Most recent mood note: {notable_mood}."
        if symptom_count
        else "Add a few symptom logs to unlock better pattern spotting."
    )
    doctor_note = (
        "Cycle summary for clinician: "
        + (f"Average cycle length around {average_cycle} days. " if average_cycle else "")
        + (f"{symptom_count} symptom logs saved." if symptom_count else "No symptom logs saved yet.")
    )
    return {
        "insight": insight,
        "pattern": pattern,
        "doctor_note": doctor_note,
        "source": "local",
    }


def local_cycle_question_fallback(question, cycles, symptoms, reason="unavailable"):
    cycle_count = len(cycles)
    symptom_count = len(symptoms)
    if reason == "missing_key":
        intro = "Gemini is not configured yet."
    elif reason == "request_failed":
        intro = "Gemini is configured, but the request failed just now."
    else:
        intro = "Gemini is unavailable right now."

    return {
        "answer": (
            f"{intro}\n"
            f"I can still see {cycle_count} cycle entries and {symptom_count} symptom logs.\n"
            f"Look at cycle length changes, symptom timing, and any notes you saved."
        ),
        "source": "local",
    }


def build_cycle_chat_history(history):
    lines = []
    for item in history[-8:]:
        role = (item.get("role") or "user").strip().lower()
        content = (item.get("content") or "").strip()
        if not content:
            continue
        label = "User" if role == "user" else "Assistant"
        lines.append(f"{label}: {content}")
    return "\n".join(lines) if lines else "No earlier conversation."


def build_report_email_html(user, cycles, symptoms):
    cycle_items = "".join(
        f"<li>{row['last_period_date']} | {row['cycle_length']}-day cycle</li>"
        for row in cycles[:8]
    ) or "<li>No cycle entries yet.</li>"
    symptom_items = "".join(
        "<li>"
        + f"{row['entry_date']} | "
        + ", ".join(
            item
            for item in [
                row["flow"],
                row["mood"],
                "cramps" if row["cramps"] else "",
                "headache" if row["headache"] else "",
                "acne" if row["acne"] else "",
                "cravings" if row["cravings"] else "",
                f"sleep {row['sleep_quality']}/5" if row["sleep_quality"] else "",
            ]
            if item
        )
        + (f" | {row['notes']}" if row["notes"] else "")
        + "</li>"
        for row in symptoms[:10]
    ) or "<li>No symptom entries yet.</li>"

    return f"""
    <div style="font-family: Arial, sans-serif; color: #2b1c28; line-height: 1.6;">
        <h2 style="margin-bottom: 8px;">Samatva Cycle Summary</h2>
        <p><strong>Name:</strong> {user['display_name']}</p>
        <p><strong>Email:</strong> {user['email'] or 'Not saved'}</p>
        <p><strong>Mobile:</strong> {user['mobile'] or 'Not saved'}</p>
        <h3>Recent cycle entries</h3>
        <ul>{cycle_items}</ul>
        <h3>Recent symptom logs</h3>
        <ul>{symptom_items}</ul>
        <p style="color: #5f4b57;">Shared from Samatva Cycle.</p>
    </div>
    """


@app.post("/api/login")
def login(data: LoginData):
    display_name = data.display_name.strip()
    email = data.email.strip().lower()
    mobile = data.mobile.strip()
    password = data.password

    if len(display_name) < 2:
        raise HTTPException(status_code=400, detail="Please enter your name.")

    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(status_code=400, detail="Please enter a valid email.")

    if not re.fullmatch(r"\+?[0-9\s-]{7,16}", mobile):
        raise HTTPException(status_code=400, detail="Please enter a valid mobile number.")

    if len(password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters.")

    if not re.search(r"[A-Z]", password):
        raise HTTPException(status_code=400, detail="Password needs at least one capital letter.")

    if not re.search(r"[^A-Za-z0-9]", password):
        raise HTTPException(status_code=400, detail="Password needs at least one special character.")

    salt = os.urandom(16)
    password_hash = salt.hex() + ":" + hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        salt,
        120000,
    ).hex()

    with get_db() as db:
        cursor = db.execute(
            "INSERT INTO users (display_name, email, mobile, password_hash) VALUES (?, ?, ?, ?)",
            (display_name, email, mobile, password_hash),
        )
        user_id = cursor.lastrowid

    if is_email_enabled():
        send_email_via_resend(
            email,
            "Welcome to Samatva Cycle",
            build_welcome_email(display_name),
        )

    return {"id": user_id, "display_name": display_name, "email": email, "mobile": mobile}


@app.post("/api/cycles")
def save_cycle(entry: CycleEntry):
    if entry.cycle_length < 21 or entry.cycle_length > 45:
        raise HTTPException(status_code=400, detail="Cycle length must be between 21 and 45 days.")

    with get_db() as db:
        user = db.execute("SELECT id FROM users WHERE id = ?", (entry.user_id,)).fetchone()
        if not user:
            raise HTTPException(status_code=404, detail="User not found.")

        existing = db.execute(
            """
            SELECT id
            FROM cycle_entries
            WHERE user_id = ? AND last_period_date = ? AND cycle_length = ?
            ORDER BY created_at DESC, id DESC
            LIMIT 1
            """,
            (entry.user_id, entry.last_period_date, entry.cycle_length),
        ).fetchone()
        if existing:
            return {"saved": False, "duplicate": True}

        db.execute(
            """
            INSERT INTO cycle_entries (user_id, last_period_date, cycle_length)
            VALUES (?, ?, ?)
            """,
            (entry.user_id, entry.last_period_date, entry.cycle_length),
        )

    return {"saved": True}


@app.get("/api/cycles/{user_id}")
def get_cycles(user_id: int):
    with get_db() as db:
        rows = db.execute(
            """
            SELECT id, last_period_date, cycle_length, created_at
            FROM cycle_entries
            WHERE user_id = ?
            ORDER BY created_at DESC, id DESC
            LIMIT 12
            """,
            (user_id,),
        ).fetchall()

    entries = []
    seen = set()
    for row in rows:
        item = dict(row)
        key = (item["last_period_date"], item["cycle_length"])
        if key in seen:
            continue
        seen.add(key)
        entries.append(item)

    return {"entries": entries}


@app.get("/api/profile/{user_id}")
def get_profile(user_id: int):
    with get_db() as db:
        user = db.execute(
            "SELECT id, display_name, email, mobile FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        if not user:
            raise HTTPException(status_code=404, detail="User not found.")

        profile = db.execute(
            "SELECT * FROM user_profiles WHERE user_id = ?",
            (user_id,),
        ).fetchone()

    return {
        "user": dict(user),
        "profile": dict(profile) if profile else None,
    }


@app.post("/api/profile")
def save_profile(data: ProfileData):
    if data.average_cycle_length < 21 or data.average_cycle_length > 45:
        raise HTTPException(status_code=400, detail="Average cycle length must be between 21 and 45.")

    if data.reminder_days_before < 0 or data.reminder_days_before > 10:
        raise HTTPException(status_code=400, detail="Reminder window must be between 0 and 10 days.")

    with get_db() as db:
        user = db.execute("SELECT id FROM users WHERE id = ?", (data.user_id,)).fetchone()
        if not user:
            raise HTTPException(status_code=404, detail="User not found.")

        db.execute(
            """
            INSERT INTO user_profiles (
                user_id, height_cm, weight_kg, average_cycle_length,
                reminder_days_before, browser_notifications, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(user_id) DO UPDATE SET
                height_cm = excluded.height_cm,
                weight_kg = excluded.weight_kg,
                average_cycle_length = excluded.average_cycle_length,
                reminder_days_before = excluded.reminder_days_before,
                browser_notifications = excluded.browser_notifications,
                updated_at = CURRENT_TIMESTAMP
            """,
            (
                data.user_id,
                data.height_cm,
                data.weight_kg,
                data.average_cycle_length,
                data.reminder_days_before,
                int(data.browser_notifications),
            ),
        )

    return {"saved": True}


@app.post("/api/symptoms")
def save_symptoms(entry: SymptomEntry):
    if entry.sleep_quality is not None and (entry.sleep_quality < 1 or entry.sleep_quality > 5):
        raise HTTPException(status_code=400, detail="Sleep quality must be from 1 to 5.")

    with get_db() as db:
        user = db.execute("SELECT id FROM users WHERE id = ?", (entry.user_id,)).fetchone()
        if not user:
            raise HTTPException(status_code=404, detail="User not found.")

        db.execute(
            """
            INSERT INTO symptom_entries (
                user_id, entry_date, flow, mood, cramps, headache,
                acne, cravings, sleep_quality, notes
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                entry.user_id,
                entry.entry_date,
                entry.flow,
                entry.mood,
                entry.cramps,
                entry.headache,
                entry.acne,
                entry.cravings,
                entry.sleep_quality,
                entry.notes,
            ),
        )

    return {"saved": True}


@app.get("/api/symptoms/{user_id}")
def get_symptoms(user_id: int):
    with get_db() as db:
        rows = db.execute(
            """
            SELECT *
            FROM symptom_entries
            WHERE user_id = ?
            ORDER BY entry_date DESC, id DESC
            LIMIT 30
            """,
            (user_id,),
        ).fetchall()

    return {"entries": [dict(row) for row in rows]}


def escape_pdf_text(value):
    return str(value).replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def build_simple_pdf(lines):
    content_lines = ["BT", "/F1 12 Tf", "50 790 Td", "16 TL"]
    for line in lines:
        content_lines.append(f"({escape_pdf_text(line)}) Tj")
        content_lines.append("T*")
    content_lines.append("ET")
    stream = "\n".join(content_lines).encode("latin-1", "replace")

    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length " + str(len(stream)).encode("ascii") + b" >>\nstream\n" + stream + b"\nendstream",
    ]

    pdf = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for index, obj in enumerate(objects, start=1):
        offsets.append(len(pdf))
        pdf.extend(f"{index} 0 obj\n".encode("ascii"))
        pdf.extend(obj)
        pdf.extend(b"\nendobj\n")

    xref_position = len(pdf)
    pdf.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
    pdf.extend(b"0000000000 65535 f \n")
    for offset in offsets[1:]:
        pdf.extend(f"{offset:010d} 00000 n \n".encode("ascii"))
    pdf.extend(
        f"trailer << /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref_position}\n%%EOF".encode("ascii")
    )
    return bytes(pdf)


@app.get("/api/report/{user_id}.pdf")
def download_report(user_id: int):
    with get_db() as db:
        user = db.execute(
            "SELECT display_name, email, mobile FROM users WHERE id = ?",
            (user_id,),
        ).fetchone()
        cycles = db.execute(
            """
            SELECT last_period_date, cycle_length, created_at
            FROM cycle_entries
            WHERE user_id = ?
            ORDER BY created_at DESC
            """,
            (user_id,),
        ).fetchall()
        symptoms = db.execute(
            """
            SELECT entry_date, flow, mood, cramps, headache, acne, cravings, sleep_quality, notes
            FROM symptom_entries
            WHERE user_id = ?
            ORDER BY entry_date DESC
            """,
            (user_id,),
        ).fetchall()

    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    lines = [
        "Samatva Cycle Health Report",
        f"Name: {user['display_name']}",
        f"Email: {user['email'] or 'Not saved'}",
        f"Mobile: {user['mobile'] or 'Not saved'}",
        "",
        "Cycle Entries",
    ]
    for row in cycles:
        lines.append(f"- {row['last_period_date']} | {row['cycle_length']}-day cycle | saved {row['created_at']}")
    if not cycles:
        lines.append("- No cycle entries yet.")

    lines.extend(["", "Symptom Entries"])
    for row in symptoms:
        symptoms_text = ", ".join(
            item for item in [
                row["flow"],
                row["mood"],
                "cramps" if row["cramps"] else "",
                "headache" if row["headache"] else "",
                "acne" if row["acne"] else "",
                "cravings" if row["cravings"] else "",
                f"sleep {row['sleep_quality']}/5" if row["sleep_quality"] else "",
            ] if item
        )
        lines.append(f"- {row['entry_date']} | {symptoms_text or 'Logged'} | {row['notes'] or ''}")
    if not symptoms:
        lines.append("- No symptom entries yet.")

    pdf = build_simple_pdf(lines[:42])
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": "attachment; filename=cycleai-report.pdf"},
    )


@app.post("/api/report/email")
def email_report(data: EmailReportRequest):
    if not is_email_enabled():
        raise HTTPException(status_code=400, detail="Email sending is not configured yet.")

    with get_db() as db:
        user = db.execute(
            "SELECT display_name, email, mobile FROM users WHERE id = ?",
            (data.user_id,),
        ).fetchone()
        cycles = db.execute(
            """
            SELECT last_period_date, cycle_length, created_at
            FROM cycle_entries
            WHERE user_id = ?
            ORDER BY created_at DESC
            """,
            (data.user_id,),
        ).fetchall()
        symptoms = db.execute(
            """
            SELECT entry_date, flow, mood, cramps, headache, acne, cravings, sleep_quality, notes
            FROM symptom_entries
            WHERE user_id = ?
            ORDER BY entry_date DESC
            """,
            (data.user_id,),
        ).fetchall()

    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    target_email = (data.email or user["email"] or "").strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", target_email):
        raise HTTPException(status_code=400, detail="A valid target email is required.")

    result = send_email_via_resend(
        target_email,
        "Your Samatva Cycle summary",
        build_report_email_html(user, cycles, symptoms),
    )
    if not result.get("sent"):
        raise HTTPException(status_code=502, detail="Could not send the email right now.")

    return {"sent": True, "email": target_email}


@app.post("/api/ai-message")
def ai_message(data: MessageRequest):
    return {"message": generate_cycle_message(data), "source": "gemini" if get_gemini_api_key() else "local"}


def generate_cycle_message(data: MessageRequest):
    fallback = build_cycle_message(data.cycle_day, data.days_until, data.pcod_category)
    api_key = get_gemini_api_key()

    if not api_key:
        return fallback

    try:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(
            model=os.getenv("GEMINI_MODEL", "gemini-2.5-flash"),
            contents=(
                f"Cycle day: {data.cycle_day}. "
                f"Days until next period: {data.days_until}. "
                f"PCOD risk category: {data.pcod_category or 'not available'}."
            ),
            config=types.GenerateContentConfig(
                system_instruction="Write one warm, short, medically cautious cycle-tracking message. Do not diagnose.",
                temperature=0.7,
                max_output_tokens=90,
            ),
        )
        return response.text.strip()
    except Exception:
        return fallback


def build_cycle_message(cycle_day, days_until, pcod_category):
    if days_until is None:
        return "Add your last period date to unlock cycle reminders and care notes."

    if days_until <= 2:
        return "Your period may be close. Keep water nearby, rest where you can, and note any symptoms that feel unusual."

    if days_until <= 7:
        return f"Your next period may arrive in about {days_until} days. A small check-in with sleep, cravings, and cramps can help later."

    if cycle_day and 10 <= cycle_day <= 18:
        return "You may be around the middle of your cycle. Energy, mood, and discharge can shift during this window."

    if pcod_category in {"Medium Risk", "High Risk"}:
        return "Your tracker can help you spot patterns. If symptoms feel persistent or disruptive, consider discussing them with a clinician."

    return "You are building useful cycle history. A few consistent entries can make the next prediction feel much clearer."


@app.get("/api/gemini-insights/{user_id}")
def gemini_insights(user_id: int):
    user, cycles, symptoms = get_cycle_and_symptom_context(user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    fallback = local_gemini_insight_fallback(cycles, symptoms)
    api_key = get_gemini_api_key()
    if not api_key:
        return fallback

    snapshot = build_data_snapshot(user, cycles, symptoms)
    try:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(
            model=os.getenv("GEMINI_MODEL", "gemini-2.5-flash"),
            contents=snapshot,
            config=types.GenerateContentConfig(
                system_instruction=(
                    "You are helping a period-tracking app. "
                    "Based only on the provided cycle and symptom logs, write three short sections. "
                    "Keep it medically cautious and never diagnose. "
                    "Format exactly as:\n"
                    "INSIGHT: ...\n"
                    "PATTERN: ...\n"
                    "DOCTOR_NOTE: ..."
                ),
                temperature=0.4,
                max_output_tokens=260,
            ),
        )
        text = (response.text or "").strip()
        parts = {}
        for line in text.splitlines():
            if ":" not in line:
                continue
            label, value = line.split(":", 1)
            parts[label.strip().upper()] = value.strip()

        return {
            "insight": parts.get("INSIGHT", fallback["insight"]),
            "pattern": parts.get("PATTERN", fallback["pattern"]),
            "doctor_note": parts.get("DOCTOR_NOTE", fallback["doctor_note"]),
            "source": "gemini",
        }
    except Exception:
        return fallback


@app.post("/api/cycle-question")
def cycle_question(data: QuestionRequest):
    user, cycles, symptoms = get_cycle_and_symptom_context(data.user_id)
    if not user:
        raise HTTPException(status_code=404, detail="User not found.")

    question = data.question.strip()
    if len(question) < 4:
        raise HTTPException(status_code=400, detail="Please ask a fuller question.")

    fallback = local_cycle_question_fallback(question, cycles, symptoms)
    api_key = get_gemini_api_key()
    if not api_key:
        return local_cycle_question_fallback(question, cycles, symptoms, reason="missing_key")

    snapshot = build_data_snapshot(user, cycles, symptoms)
    prior_chat = build_cycle_chat_history(data.history)
    try:
        from google import genai
        from google.genai import types

        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(
            model=os.getenv("GEMINI_MODEL", "gemini-2.5-flash"),
            contents=(
                f"{snapshot}\n\n"
                f"Earlier conversation:\n{prior_chat}\n\n"
                f"Latest user question: {question}"
            ),
            config=types.GenerateContentConfig(
                system_instruction=(
                    "You are answering questions inside a period-tracking app. "
                    "Continue the ongoing conversation naturally. "
                    "Use only the provided cycle and symptom history plus the earlier conversation context. "
                    "Be warm, medically cautious, and conversational, like a calm doctor-friend. Never diagnose. "
                    "Reply in 2 to 5 short chat lines, not a long paragraph. "
                    "Keep each line compact and natural. "
                    "If the data is too thin, say so clearly and suggest what to track next."
                ),
                temperature=0.4,
                max_output_tokens=220,
            ),
        )
        return {"answer": (response.text or "").strip() or fallback["answer"], "source": "gemini"}
    except Exception:
        return local_cycle_question_fallback(question, cycles, symptoms, reason="request_failed")


@app.post("/predict")
def predict(data: UserData):
    values = pd.DataFrame([[
        data.age,
        data.bmi,
        data.cycle_length,
        data.weight_gain,
        data.hair_growth,
        data.acne,
    ]], columns=FEATURE_NAMES)

    values = scaler.transform(values)
    prob = model.predict_proba(values)[0][1] * 100

    if prob < 30:
        category = "Low Risk"
        color = "#16a34a"
        tips = ["Keep tracking your cycle", "Maintain balanced meals and movement"]
    elif prob < 70:
        category = "Medium Risk"
        color = "#d97706"
        tips = ["Watch changes in cycle length", "Consider discussing symptoms with a clinician"]
    else:
        category = "High Risk"
        color = "#dc2626"
        tips = ["Book a medical consultation", "Bring your cycle history and symptom notes"]

    return {
        "risk_score": round(prob, 2),
        "category": category,
        "color": color,
        "tips": tips,
    }

const DAY_IN_MS = 1000 * 60 * 60 * 24;

let currentUser = JSON.parse(localStorage.getItem("cycleaiUser") || "null");
let cycleEntries = [];
let symptomEntries = [];
let userProfile = null;
let latestRiskCategory = null;
let geminiInsightsCache = null;
let cycleQuestionHistory = [];

function escapeHtml(value) {
    return String(value)
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&#39;");
}

function parseDateInput(value) {
    if (!value) {
        return null;
    }

    const [year, month, day] = value.split("-").map(Number);
    return new Date(year, month - 1, day);
}

function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function formatDate(date) {
    return date.toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric"
    });
}

function latestCycle() {
    return cycleEntries[0] || null;
}

function toDateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function showApp() {
    document.getElementById("loginPage").classList.add("hidden");
    document.getElementById("appShell").classList.remove("hidden");
    document.getElementById("userBadge").textContent = currentUser.display_name;
    document.getElementById("dashboardIntro").textContent = `Welcome, ${currentUser.display_name}. Your cycle overview lives here.`;
    loadCycleChatHistory();
    renderCycleChat();
}

function getCycleChatStorageKey() {
    return currentUser ? `samatvaCycleChat:${currentUser.id}` : null;
}

function loadCycleChatHistory() {
    const key = getCycleChatStorageKey();
    if (!key) {
        cycleQuestionHistory = [];
        return;
    }

    try {
        cycleQuestionHistory = JSON.parse(localStorage.getItem(key) || "[]");
    } catch {
        cycleQuestionHistory = [];
    }
}

function saveCycleChatHistory() {
    const key = getCycleChatStorageKey();
    if (!key) {
        return;
    }
    localStorage.setItem(key, JSON.stringify(cycleQuestionHistory.slice(-12)));
}

function renderCycleChat() {
    const chat = document.getElementById("cycleAnswer");
    if (!chat) {
        return;
    }

    if (!cycleQuestionHistory.length) {
        chat.classList.add("hidden");
        chat.innerHTML = "";
        return;
    }

    chat.classList.remove("hidden");
    chat.innerHTML = cycleQuestionHistory.map((item) => `
        <article class="chat-bubble ${item.role === "user" ? "user" : "assistant"}">
            <span class="chat-label">${item.role === "user" ? "You" : "Gemini"}</span>
            <p>${escapeHtml(item.content)}</p>
        </article>
    `).join("");
    chat.scrollTop = chat.scrollHeight;
}

function clearCycleChat() {
    cycleQuestionHistory = [];
    saveCycleChatHistory();
    renderCycleChat();
}

async function startSession() {
    const displayName = document.getElementById("displayName").value;
    const email = document.getElementById("email").value;
    const mobile = document.getElementById("mobile").value;
    const password = document.getElementById("password").value;
    const error = document.getElementById("loginError");
    error.textContent = "";

    if (!/[A-Z]/.test(password) || !/[^A-Za-z0-9]/.test(password) || password.length < 8) {
        error.textContent = "Password must be 8+ characters with one capital letter and one special character.";
        return;
    }

    try {
        const response = await fetch("/api/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ display_name: displayName, email, mobile, password })
        });

        if (!response.ok) {
            const result = await response.json();
            throw new Error(result.detail || "Could not start your session.");
        }

        currentUser = await response.json();
        localStorage.setItem("cycleaiUser", JSON.stringify(currentUser));
        geminiInsightsCache = null;
        showApp();
        await loadAllUserData();
        showPage("dashboard");
    } catch (err) {
        error.textContent = err.message;
    }
}

function logout() {
    localStorage.removeItem("cycleaiUser");
    currentUser = null;
    cycleEntries = [];
    symptomEntries = [];
    userProfile = null;
    geminiInsightsCache = null;
    cycleQuestionHistory = [];
    document.getElementById("appShell").classList.add("hidden");
    document.getElementById("loginPage").classList.remove("hidden");
    updateDailyCheckCard();
}

function resetDashboardStats() {
    document.getElementById("current-day").textContent = "--";
    document.getElementById("next-period").textContent = "Set in tracker";
    document.getElementById("days-until").textContent = "--";
    updateCycleRing(null, null, null);
    updateDailyCheckCard();
}

function updateDailyCheckCard() {
    const badge = document.getElementById("dailyCheckBadge");
    const title = document.getElementById("dailyCheckTitle");
    const body = document.getElementById("dailyCheckBody");
    const action = document.getElementById("dailyCheckAction");

    if (!badge || !title || !body || !action) {
        return;
    }

    if (!currentUser) {
        badge.textContent = "Waiting";
        title.textContent = "Small notes turn into patterns fast.";
        body.textContent = "Keep one gentle log today so tomorrow's view has more context.";
        action.textContent = "Open daily check";
        return;
    }

    const todayKey = toDateKey(new Date());
    const todaysLog = symptomEntries.find((entry) => entry.entry_date === todayKey);
    const timing = getCurrentCycleDayAndDaysUntil();

    if (timing.daysUntil === null) {
        badge.textContent = "Setup";
        title.textContent = "Add your first cycle entry.";
        body.textContent = "Start with your latest period date so the daily check can follow your cycle properly.";
        action.textContent = "Open tracker";
        return;
    }

    if (!todaysLog) {
        badge.textContent = timing.daysUntil <= 2 ? "Due soon" : "Open";
        title.textContent = "Today's check is still open.";
        body.textContent = timing.daysUntil <= 2
            ? `Your predicted start is close in about ${timing.daysUntil} day${timing.daysUntil === 1 ? "" : "s"}. Log today's symptoms before the window shifts.`
            : `You are on cycle day ${timing.cycleDay}. Add a quick symptom note so tomorrow's summary has fresh context.`;
        action.textContent = "Log symptoms";
        return;
    }

    const tags = [todaysLog.flow, todaysLog.mood, todaysLog.cramps ? "cramps" : "", todaysLog.headache ? "headache" : "", todaysLog.acne ? "acne" : "", todaysLog.cravings ? "cravings" : ""]
        .filter(Boolean)
        .slice(0, 3)
        .join(", ");

    badge.textContent = "Done";
    title.textContent = "Today's check is saved.";
    body.textContent = tags
        ? `Saved for today with ${tags}. You can add more detail any time from the Symptoms page.`
        : "Today's symptom entry is already saved. You can update it any time from the Symptoms page.";
    action.textContent = "Review symptoms";
}

function openDailyCheck() {
    const timing = getCurrentCycleDayAndDaysUntil();
    const targetPage = timing.daysUntil === null ? "tracker" : "symptoms";
    showPage(targetPage);

    if (targetPage === "symptoms") {
        const symptomDate = document.getElementById("symptomDate");
        if (symptomDate) {
            symptomDate.value = toDateKey(new Date());
        }
    }
}

function updateCycleRing(cycleDay, cycleLength, daysUntil) {
    const ring = document.getElementById("cycleRing");
    const caption = document.getElementById("cycleRingCaption");
    const subtext = document.getElementById("cycleRingSubtext");
    const heroStatus = document.getElementById("heroTodayStatus");

    if (!ring || !caption || !subtext || !heroStatus) {
        return;
    }

    if (!cycleDay || !cycleLength) {
        ring.style.setProperty("--ring-angle", "0deg");
        caption.textContent = "No cycle saved yet";
        subtext.textContent = "Add your last period date to light this up.";
        heroStatus.textContent = "Waiting for cycle data";
        return;
    }

    const progress = Math.max(0, Math.min(cycleDay / cycleLength, 1));
    ring.style.setProperty("--ring-angle", `${progress * 360}deg`);
    caption.textContent = `Day ${cycleDay} of about ${cycleLength}`;

    if (daysUntil <= 0) {
        subtext.textContent = "Your predicted start window is right around now.";
        heroStatus.textContent = "Predicted window is here";
    } else if (daysUntil <= 2) {
        subtext.textContent = `Your next predicted start is close, in about ${daysUntil} day${daysUntil === 1 ? "" : "s"}.`;
        heroStatus.textContent = "Period may be close";
    } else if (daysUntil <= 7) {
        subtext.textContent = `You are in the pre-period window with about ${daysUntil} days to go.`;
        heroStatus.textContent = "Pre-period window";
    } else if (cycleDay >= 10 && cycleDay <= 18) {
        subtext.textContent = "This looks like a mid-cycle stretch, which is useful for symptom context.";
        heroStatus.textContent = "Mid-cycle check";
    } else {
        subtext.textContent = `You are ${daysUntil} day${daysUntil === 1 ? "" : "s"} away from the next predicted start.`;
        heroStatus.textContent = "Steady tracking";
    }
}

function syncTrackerInputs() {
    const saved = latestCycle();

    if (!saved) {
        return;
    }

    document.getElementById("date").value = saved.last_period_date;
    document.getElementById("cycle").value = saved.cycle_length;
    document.getElementById("cycle_length").value = saved.cycle_length;
}

function showPage(page) {
    document.querySelectorAll(".page").forEach((section) => {
        section.classList.add("hidden");
        section.classList.remove("page-visible");
    });

    const activePage = document.getElementById(page);
    activePage.classList.remove("hidden");
    window.requestAnimationFrame(() => {
        activePage.classList.add("page-visible");
    });

    document.querySelectorAll(".nav-button[data-page]").forEach((button) => {
        button.classList.toggle("active", button.dataset.page === page);
    });

    if (page === "dashboard") {
        updateStats();
        updateReportSummary();
        updateDailySnapshot();
        updateCarePlan();
        updateRecentChanges();
        refreshAiMessage();
        loadGeminiInsights();
    }

    if (page === "tracker") {
        updateTrackerThought();
        window.setTimeout(showThoughtPopup, 500);
    }

    if (page === "calendar") {
        renderCalendar();
    }

    if (page === "reports") {
        updateReportSummary();
        loadGeminiInsights();
    }
}

function updateStats() {
    const saved = latestCycle();

    if (!saved) {
        resetDashboardStats();
        return;
    }

    const lastPeriodDate = parseDateInput(saved.last_period_date);
    const cycleLength = Number(saved.cycle_length);
    const today = startOfDay(new Date());
    const elapsedDays = Math.max(0, Math.floor((today - lastPeriodDate) / DAY_IN_MS));
    const currentDay = (elapsedDays % cycleLength) + 1;

    const nextPeriodDate = new Date(lastPeriodDate);
    while (nextPeriodDate <= today) {
        nextPeriodDate.setDate(nextPeriodDate.getDate() + cycleLength);
    }

    const daysUntil = Math.round((nextPeriodDate - today) / DAY_IN_MS);

    document.getElementById("current-day").textContent = currentDay;
    document.getElementById("next-period").textContent = formatDate(nextPeriodDate);
    document.getElementById("days-until").textContent = daysUntil;
    updateCycleRing(currentDay, cycleLength, daysUntil);
    updateDailyCheckCard();
    maybeShowBrowserReminder(daysUntil);
}

const thoughts = [
    "Mood shifts are useful notes, not personal failures.",
    "A cycle log gets smarter with every saved month.",
    "Cravings, cramps, sleep, and stress all belong in the same story.",
    "Late periods can happen for many reasons; patterns matter more than panic.",
    "Your body is allowed to change. Tracking helps you meet it with context."
];

function randomThought() {
    return thoughts[Math.floor(Math.random() * thoughts.length)];
}

function updateTrackerThought() {
    document.getElementById("trackerThought").textContent = randomThought();
}

function showThoughtPopup() {
    if (document.getElementById("tracker").classList.contains("hidden")) {
        return;
    }

    document.getElementById("modalThought").textContent = randomThought();
    document.getElementById("thoughtModal").classList.remove("hidden");
}

function hideThoughtPopup() {
    document.getElementById("thoughtModal").classList.add("hidden");
}

async function loadCycles() {
    if (!currentUser) {
        return;
    }

    const response = await fetch(`/api/cycles/${currentUser.id}`);
    const result = await response.json();
    cycleEntries = result.entries || [];
    geminiInsightsCache = null;
    syncTrackerInputs();
    updateStats();
    updateHistory();
    updateDailyCheckCard();
}

async function loadProfile() {
    if (!currentUser) {
        return;
    }

    const response = await fetch(`/api/profile/${currentUser.id}`);
    const result = await response.json();
    userProfile = result.profile || null;

    if (userProfile) {
        document.getElementById("profileHeight").value = userProfile.height_cm || "";
        document.getElementById("profileWeight").value = userProfile.weight_kg || "";
        document.getElementById("profileCycle").value = userProfile.average_cycle_length || 28;
        document.getElementById("profileReminder").value = userProfile.reminder_days_before || 3;
        document.getElementById("profileNotifications").checked = Boolean(userProfile.browser_notifications);
        document.getElementById("height_cm").value = userProfile.height_cm || "";
        document.getElementById("weight_kg").value = userProfile.weight_kg || "";
    }

    updateDailyCheckCard();
}

async function loadSymptoms() {
    if (!currentUser) {
        return;
    }

    const response = await fetch(`/api/symptoms/${currentUser.id}`);
    const result = await response.json();
    symptomEntries = result.entries || [];
    geminiInsightsCache = null;
    updateSymptomList();
    updateDailyCheckCard();
}

async function loadAllUserData() {
    await loadProfile();
    await loadCycles();
    await loadSymptoms();
    updateReportSummary();
    updateDailySnapshot();
    updateCarePlan();
    updateRecentChanges();
    renderCalendar();
    await loadGeminiInsights();
}

async function calc() {
    const dateValue = document.getElementById("date").value;
    const cycle = Number(document.getElementById("cycle").value);
    const lastPeriodDate = parseDateInput(dateValue);
    const resultDate = document.getElementById("resultDate");
    const today = startOfDay(new Date());
    const saveButton = document.querySelector("#tracker .btn-primary");

    if (!currentUser) {
        resultDate.classList.remove("hidden");
        resultDate.textContent = "Please begin from the welcome screen first.";
        return;
    }

    if (!lastPeriodDate || cycle < 21 || cycle > 45) {
        resultDate.classList.remove("hidden");
        resultDate.textContent = "Please enter a valid date and a cycle length between 21 and 45 days.";
        return;
    }

    if (lastPeriodDate > today) {
        resultDate.classList.remove("hidden");
        resultDate.textContent = "Last period date cannot be in the future.";
        return;
    }

    const nextPeriodDate = new Date(lastPeriodDate);
    nextPeriodDate.setDate(nextPeriodDate.getDate() + cycle);

    try {
        if (saveButton) {
            saveButton.disabled = true;
            saveButton.textContent = "Saving...";
        }

        const response = await fetch("/api/cycles", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                user_id: currentUser.id,
                last_period_date: dateValue,
                cycle_length: cycle
            })
        });

        if (!response.ok) {
            const result = await response.json();
            throw new Error(result.detail || "Could not save cycle entry.");
        }

        const result = await response.json();
        await loadCycles();
        await refreshAiMessage();
        await loadGeminiInsights(true);
        updateCarePlan();
        resultDate.classList.remove("hidden");
        resultDate.innerHTML = result.duplicate
            ? `<strong>Next Period:</strong> ${formatDate(nextPeriodDate)}<br><span>This cycle entry was already saved, so history was left unchanged.</span>`
            : `<strong>Next Period:</strong> ${formatDate(nextPeriodDate)}<br><span>Saved to SQLite and reflected on your dashboard.</span>`;
    } catch (err) {
        resultDate.classList.remove("hidden");
        resultDate.textContent = err.message;
    } finally {
        if (saveButton) {
            saveButton.disabled = false;
            saveButton.textContent = "Save and Calculate";
        }
    }
}

async function saveProfile() {
    const resultBox = document.getElementById("profileResult");
    const payload = {
        user_id: currentUser.id,
        height_cm: Number(document.getElementById("profileHeight").value) || null,
        weight_kg: Number(document.getElementById("profileWeight").value) || null,
        average_cycle_length: Number(document.getElementById("profileCycle").value) || 28,
        reminder_days_before: Number(document.getElementById("profileReminder").value) || 3,
        browser_notifications: document.getElementById("profileNotifications").checked
    };

    try {
        const response = await fetch("/api/profile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            const result = await response.json();
            throw new Error(result.detail || "Could not save profile.");
        }

        await loadProfile();
        updateDailySnapshot();
        resultBox.classList.remove("hidden");
        resultBox.textContent = "Profile saved.";
    } catch (err) {
        resultBox.classList.remove("hidden");
        resultBox.textContent = err.message;
    }
}

async function saveSymptoms() {
    const resultBox = document.getElementById("symptomResult");
    const payload = {
        user_id: currentUser.id,
        entry_date: document.getElementById("symptomDate").value || toDateKey(new Date()),
        flow: document.getElementById("flow").value || null,
        mood: document.getElementById("mood").value || null,
        cramps: document.getElementById("cramps").checked ? 1 : 0,
        headache: document.getElementById("headache").checked ? 1 : 0,
        acne: document.getElementById("symptomAcne").checked ? 1 : 0,
        cravings: document.getElementById("cravings").checked ? 1 : 0,
        sleep_quality: Number(document.getElementById("sleepQuality").value) || null,
        notes: document.getElementById("symptomNotes").value || null
    };

    try {
        const response = await fetch("/api/symptoms", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        if (!response.ok) {
            const result = await response.json();
            throw new Error(result.detail || "Could not save symptoms.");
        }

        await loadSymptoms();
        updateReportSummary();
        updateDailySnapshot();
        updateDailyCheckCard();
        await loadGeminiInsights(true);
        resultBox.classList.remove("hidden");
        resultBox.textContent = "Symptom log saved.";
    } catch (err) {
        resultBox.classList.remove("hidden");
        resultBox.textContent = err.message;
    }
}

function updateSymptomList() {
    const list = document.getElementById("symptomList");

    if (!symptomEntries.length) {
        list.innerHTML = "<li>No symptom logs yet.</li>";
        return;
    }

    list.innerHTML = symptomEntries.slice(0, 8).map((entry) => {
        const tags = [entry.flow, entry.mood, entry.cramps ? "Cramps" : "", entry.headache ? "Headache" : "", entry.acne ? "Acne" : "", entry.cravings ? "Cravings" : ""]
            .filter(Boolean)
            .join(", ");
        return `<li><strong>${formatDate(parseDateInput(entry.entry_date))}</strong><span>${tags || "Logged"}</span></li>`;
    }).join("");
}

function getNextPeriodDate() {
    const saved = latestCycle();
    if (!saved) {
        return null;
    }

    const today = startOfDay(new Date());
    const nextPeriodDate = parseDateInput(saved.last_period_date);
    const cycleLength = Number(saved.cycle_length);

    while (nextPeriodDate <= today) {
        nextPeriodDate.setDate(nextPeriodDate.getDate() + cycleLength);
    }

    return nextPeriodDate;
}

function getCurrentCycleDayAndDaysUntil() {
    const saved = latestCycle();
    if (!saved) {
        return { cycleDay: null, daysUntil: null };
    }

    const lastPeriodDate = parseDateInput(saved.last_period_date);
    const cycleLength = Number(saved.cycle_length);
    const today = startOfDay(new Date());
    const elapsedDays = Math.max(0, Math.floor((today - lastPeriodDate) / DAY_IN_MS));
    const nextPeriodDate = getNextPeriodDate();

    return {
        cycleDay: (elapsedDays % cycleLength) + 1,
        daysUntil: Math.round((nextPeriodDate - today) / DAY_IN_MS)
    };
}

async function refreshAiMessage() {
    const messageEl = document.getElementById("cycleMessage");
    if (!messageEl || !currentUser) {
        return;
    }

    const timing = getCurrentCycleDayAndDaysUntil();
    try {
        const response = await fetch("/api/ai-message", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                user_id: currentUser.id,
                cycle_day: timing.cycleDay,
                days_until: timing.daysUntil,
                pcod_category: latestRiskCategory
            })
        });
        const result = await response.json();
        messageEl.textContent = result.message;
    } catch (err) {
        messageEl.textContent = buildLocalMessage(timing.cycleDay, timing.daysUntil);
    }
}

function buildLocalMessage(cycleDay, daysUntil) {
    if (daysUntil === null) {
        return "Add your last period date to unlock cycle reminders and care notes.";
    }
    if (daysUntil <= 2) {
        return "Your period may be close. Keep water nearby, rest where you can, and note any symptoms that feel unusual.";
    }
    if (daysUntil <= 7) {
        return `Your next period may arrive in about ${daysUntil} days. A small check-in can help later.`;
    }
    if (cycleDay >= 10 && cycleDay <= 18) {
        return "You may be around the middle of your cycle. Energy and mood can shift during this window.";
    }
    return "You are building useful cycle history. A few consistent entries can make predictions feel clearer.";
}

function renderCalendar() {
    const grid = document.getElementById("calendarGrid");
    const title = document.getElementById("calendarTitle");
    if (!grid || !title) {
        return;
    }

    const today = new Date();
    const year = today.getFullYear();
    const month = today.getMonth();
    const monthName = today.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const firstDay = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const savedDates = new Set(cycleEntries.map((entry) => entry.last_period_date));
    const predicted = getNextPeriodDate();
    const predictedKey = predicted ? toDateKey(predicted) : null;

    title.textContent = monthName;
    grid.innerHTML = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
        .map((day) => `<div class="calendar-head">${day}</div>`)
        .join("");

    for (let i = 0; i < firstDay.getDay(); i += 1) {
        grid.innerHTML += "<div class='calendar-day muted-day'></div>";
    }

    for (let day = 1; day <= daysInMonth; day += 1) {
        const date = new Date(year, month, day);
        const key = toDateKey(date);
        const classes = [
            "calendar-day",
            savedDates.has(key) ? "saved-day" : "",
            key === predictedKey ? "predicted-day" : "",
            key === toDateKey(today) ? "today-day" : ""
        ].filter(Boolean).join(" ");
        grid.innerHTML += `<div class="${classes}"><span>${day}</span></div>`;
    }
}

function updateReportSummary() {
    const summary = document.getElementById("reportSummary");
    if (!summary) {
        return;
    }

    const cycleLengths = cycleEntries.map((entry) => Number(entry.cycle_length));
    const average = cycleLengths.length
        ? Math.round(cycleLengths.reduce((total, item) => total + item, 0) / cycleLengths.length)
        : "--";
    const mostRecent = latestCycle() ? formatDate(parseDateInput(latestCycle().last_period_date)) : "--";

    summary.innerHTML = `
        <p><strong>${cycleEntries.length}</strong><span>cycle entries</span></p>
        <p><strong>${symptomEntries.length}</strong><span>symptom logs</span></p>
        <p><strong>${average}</strong><span>average cycle length</span></p>
        <p><strong>${mostRecent}</strong><span>latest period start</span></p>
    `;
}

function renderGeminiInsights(data) {
    const insightEl = document.getElementById("geminiInsight");
    const patternEl = document.getElementById("geminiPattern");
    const doctorEl = document.getElementById("doctorSummary");
    const dailyInsightEl = document.getElementById("tip-text");
    const sourceBadgeEl = document.getElementById("geminiSourceBadge");
    if (insightEl) {
        insightEl.textContent = data.insight;
    }
    if (patternEl) {
        patternEl.textContent = data.pattern;
    }
    if (doctorEl) {
        doctorEl.textContent = data.doctor_note;
    }
    if (dailyInsightEl) {
        dailyInsightEl.textContent = data.pattern || data.insight;
    }
    if (sourceBadgeEl) {
        sourceBadgeEl.textContent = data.source === "gemini" ? "Gemini" : "Local";
    }
}

async function askCycleQuestion() {
    const input = document.getElementById("cycleQuestion");
    const sourceBadge = document.getElementById("questionSourceBadge");
    if (!input || !currentUser) {
        return;
    }

    const question = input.value.trim();
    if (question.length < 4) {
        cycleQuestionHistory.push({ role: "assistant", content: "Please ask a fuller question." });
        saveCycleChatHistory();
        renderCycleChat();
        return;
    }

    cycleQuestionHistory.push({ role: "user", content: question });
    cycleQuestionHistory.push({ role: "assistant", content: "Thinking through your logs..." });
    saveCycleChatHistory();
    renderCycleChat();
    input.value = "";

    try {
        const response = await fetch("/api/cycle-question", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                user_id: currentUser.id,
                question,
                history: cycleQuestionHistory.slice(0, -1)
            })
        });
        const result = await response.json();
        if (!response.ok) {
            throw new Error(result.detail || "Could not answer that question.");
        }
        cycleQuestionHistory[cycleQuestionHistory.length - 1] = {
            role: "assistant",
            content: result.answer
        };
        saveCycleChatHistory();
        renderCycleChat();
        if (sourceBadge) {
            sourceBadge.textContent = result.source === "gemini" ? "Gemini" : "Local";
        }
    } catch (err) {
        cycleQuestionHistory[cycleQuestionHistory.length - 1] = {
            role: "assistant",
            content: err.message
        };
        saveCycleChatHistory();
        renderCycleChat();
        if (sourceBadge) {
            sourceBadge.textContent = "Local";
        }
    }
}

async function loadGeminiInsights(forceRefresh = false) {
    if (!currentUser) {
        return;
    }

    const hasEnoughData = cycleEntries.length || symptomEntries.length;
    if (!hasEnoughData) {
        renderGeminiInsights({
            insight: "Add cycle and symptom history to unlock a smarter summary.",
            pattern: "Gemini can look for trends once you have a few logs saved.",
            doctor_note: "Build a few entries, then generate a concise note for a doctor visit.",
            source: "local"
        });
        return;
    }

    if (geminiInsightsCache && !forceRefresh) {
        renderGeminiInsights(geminiInsightsCache);
        return;
    }

    try {
        const response = await fetch(`/api/gemini-insights/${currentUser.id}`);
        const result = await response.json();
        if (!response.ok) {
            throw new Error(result.detail || "Could not load Gemini insights.");
        }
        geminiInsightsCache = result;
        renderGeminiInsights(result);
    } catch (err) {
        renderGeminiInsights({
            insight: "Gemini insights are unavailable right now.",
            pattern: "Your saved cycle and symptom logs are still available locally.",
            doctor_note: "Use the PDF export for a doctor visit if the AI summary is unavailable.",
            source: "local"
        });
    }
}

function updateDailySnapshot() {
    const snapshot = document.getElementById("dailySnapshot");
    if (!snapshot) {
        return;
    }

    const timing = getCurrentCycleDayAndDaysUntil();
    const todayKey = toDateKey(new Date());
    const todaysLog = symptomEntries.find((entry) => entry.entry_date === todayKey);
    const profileReady = userProfile?.height_cm && userProfile?.weight_kg;
    const reminderStatus = "Notification" in window && Notification.permission === "granted"
        ? "Browser reminders on"
        : "Browser reminders off";

    snapshot.innerHTML = `
        <p><strong>${timing.cycleDay || "--"}</strong><span>cycle day</span></p>
        <p><strong>${timing.daysUntil ?? "--"}</strong><span>days until period</span></p>
        <p><strong>${todaysLog ? "Done" : "Open"}</strong><span>today's symptom log</span></p>
        <p><strong>${profileReady ? "Ready" : "Missing"}</strong><span>profile BMI details</span></p>
        <p class="wide"><strong>${reminderStatus}</strong><span>browser reminder status</span></p>
    `;

    updateDailyCheckCard();
}

function updateRecentChanges() {
    const list = document.getElementById("changesList");
    if (!list) {
        return;
    }

    const items = [];
    if (cycleEntries.length >= 2) {
        const latest = Number(cycleEntries[0].cycle_length);
        const previous = Number(cycleEntries[1].cycle_length);
        const diff = latest - previous;
        if (diff === 0) {
            items.push("Your latest two saved cycles are the same length.");
        } else {
            items.push(`Your latest cycle length changed by ${Math.abs(diff)} day${Math.abs(diff) === 1 ? "" : "s"} compared with the previous one.`);
        }
    }

    const symptomFlags = { cramps: 0, headache: 0, acne: 0, cravings: 0 };
    symptomEntries.slice(0, 5).forEach((entry) => {
        if (entry.cramps) symptomFlags.cramps += 1;
        if (entry.headache) symptomFlags.headache += 1;
        if (entry.acne) symptomFlags.acne += 1;
        if (entry.cravings) symptomFlags.cravings += 1;
    });
    const repeatedSymptom = Object.entries(symptomFlags).sort((a, b) => b[1] - a[1])[0];
    if (repeatedSymptom && repeatedSymptom[1] > 1) {
        items.push(`${repeatedSymptom[0].charAt(0).toUpperCase() + repeatedSymptom[0].slice(1)} appears in multiple recent logs.`);
    }

    const recentSleepScores = symptomEntries
        .map((entry) => Number(entry.sleep_quality) || null)
        .filter(Boolean)
        .slice(0, 4);
    if (recentSleepScores.length >= 2) {
        const averageSleep = (recentSleepScores.reduce((sum, value) => sum + value, 0) / recentSleepScores.length).toFixed(1);
        items.push(`Recent sleep quality averages ${averageSleep}/5 across your latest logs.`);
    }

    if (!items.length) {
        items.push("Save a couple more cycles or symptom logs to unlock change tracking.");
    }

    list.innerHTML = items.map((item) => `<li>${item}</li>`).join("");
}

function updateCarePlan() {
    const label = document.getElementById("carePlanLabel");
    const list = document.getElementById("carePlanList");
    if (!label || !list) {
        return;
    }

    const timing = getCurrentCycleDayAndDaysUntil();
    if (timing.daysUntil === null) {
        label.textContent = "Waiting for cycle data";
        list.innerHTML = "<li>Add your latest period date to get a useful plan.</li>";
        return;
    }

    if (timing.daysUntil <= 2) {
        label.textContent = "Period may be close";
        list.innerHTML = [
            "Keep hydration and easy meals in reach.",
            "Log cramps, flow, sleep, and mood today.",
            "Use heat, rest, or clinician-approved pain support if needed."
        ].map((item) => `<li>${item}</li>`).join("");
        return;
    }

    if (timing.daysUntil <= 7) {
        label.textContent = "Pre-period window";
        list.innerHTML = [
            "Notice cravings, bloating, acne, or mood changes.",
            "Prioritize sleep consistency for the next few nights.",
            "Prepare supplies before the predicted date."
        ].map((item) => `<li>${item}</li>`).join("");
        return;
    }

    if (timing.cycleDay >= 10 && timing.cycleDay <= 18) {
        label.textContent = "Mid-cycle check";
        list.innerHTML = [
            "Track discharge, energy, and mood changes.",
            "Keep movement gentle if your body feels sensitive.",
            "Save any unusual pain or spotting as a symptom note."
        ].map((item) => `<li>${item}</li>`).join("");
        return;
    }

    label.textContent = "Steady tracking";
    list.innerHTML = [
        "Add one symptom note today, even if nothing feels intense.",
        "Keep your profile height and weight updated for BMI.",
        "Export a PDF report before any doctor visit."
    ].map((item) => `<li>${item}</li>`).join("");
}

function downloadReport() {
    if (!currentUser) {
        return;
    }
    window.location.href = `/api/report/${currentUser.id}.pdf`;
}

async function emailReport() {
    const status = document.getElementById("emailReportStatus");
    if (!currentUser || !status) {
        return;
    }

    status.textContent = "Sending report email...";
    try {
        const response = await fetch("/api/report/email", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ user_id: currentUser.id })
        });
        const result = await response.json();
        if (!response.ok) {
            throw new Error(result.detail || "Could not send the report email.");
        }
        status.textContent = `Report email sent to ${result.email}.`;
    } catch (err) {
        status.textContent = err.message;
    }
}

async function enableBrowserReminder() {
    if (!("Notification" in window)) {
        alert("Browser notifications are not available here.");
        return;
    }

    const permission = await Notification.requestPermission();
    if (permission === "granted") {
        new Notification("Samatva Cycle reminders enabled", {
            body: "You will see reminders while this app is open."
        });
        updateDailySnapshot();
    }
}

function maybeShowBrowserReminder(daysUntil) {
    if (!("Notification" in window) || Notification.permission !== "granted") {
        return;
    }

    const reminderDays = userProfile?.reminder_days_before ?? 3;
    const key = `cycleaiReminder:${toDateKey(new Date())}`;

    if (daysUntil <= reminderDays && !localStorage.getItem(key)) {
        new Notification("Samatva Cycle check-in", {
            body: `Your next period may arrive in about ${daysUntil} day${daysUntil === 1 ? "" : "s"}.`
        });
        localStorage.setItem(key, "sent");
    }
}

function updateHistory() {
    const list = document.getElementById("history-list");

    if (!cycleEntries.length) {
        list.innerHTML = "<li>No history yet. Save your cycle info to start tracking.</li>";
        return;
    }

    list.innerHTML = cycleEntries
        .map((entry) => `<li><strong>${formatDate(parseDateInput(entry.last_period_date))}</strong><span>${entry.cycle_length}-day cycle</span></li>`)
        .join("");
}

function calculateBmi() {
    const heightCm = Number(document.getElementById("height_cm").value);
    const weightKg = Number(document.getElementById("weight_kg").value);

    if (heightCm < 100 || heightCm > 230 || weightKg < 25 || weightKg > 250) {
        alert("Please enter a realistic height and weight.");
        return;
    }

    const heightM = heightCm / 100;
    const bmi = weightKg / (heightM * heightM);
    document.getElementById("bmi").value = bmi.toFixed(1);
}

async function predict() {
    const age = Number(document.getElementById("age").value);
    const bmi = Number(document.getElementById("bmi").value);
    const cycleLength = Number(document.getElementById("cycle_length").value);
    const weightGain = Number(document.getElementById("weight_gain").value);
    const hairGrowth = Number(document.getElementById("hair_growth").value);
    const acne = Number(document.getElementById("acne").value);

    if (
        age < 10 || age > 60 ||
        bmi < 10 || bmi > 60 ||
        cycleLength < 21 || cycleLength > 45 ||
        ![0, 1].includes(weightGain) ||
        ![0, 1].includes(hairGrowth) ||
        ![0, 1].includes(acne)
    ) {
        alert("Please enter valid values.");
        return;
    }

    const payload = {
        age,
        bmi,
        cycle_length: cycleLength,
        weight_gain: weightGain,
        hair_growth: hairGrowth,
        acne
    };

    document.getElementById("loading").classList.remove("hidden");

    try {
        const response = await fetch("/predict", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        });

        const result = await response.json();
        latestRiskCategory = result.category;

        document.getElementById("output").innerHTML = `
            <div class="progress-bar">
                <div class="progress" style="width:${result.risk_score}%; background:${result.color}"></div>
            </div>
            <div class="result-summary">
                <h2>${result.risk_score}% Risk</h2>
                <span style="color:${result.color}">${result.category}</span>
            </div>
            <div class="recommendations">
                <h4>Next steps</h4>
                <ul>${result.tips.map((tip) => `<li>${tip}</li>`).join("")}</ul>
            </div>
        `;
    } catch (error) {
        document.getElementById("output").textContent = "Error connecting to server.";
    } finally {
        document.getElementById("loading").classList.add("hidden");
    }
}

if (currentUser) {
    showApp();
    loadAllUserData();
} else {
    document.getElementById("loginPage").classList.remove("hidden");
    updateDailyCheckCard();
}

document.getElementById("symptomDate").value = toDateKey(new Date());

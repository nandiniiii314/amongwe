const DAY_IN_MS = 1000 * 60 * 60 * 24;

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

function getSavedCycleData() {
    const lastPeriod = localStorage.getItem("lastPeriod");
    const cycleLength = Number(localStorage.getItem("cycleLength"));

    if (!lastPeriod || !cycleLength) {
        return null;
    }

    return {
        lastPeriod,
        cycleLength
    };
}

function resetDashboardStats() {
    document.getElementById("current-day").textContent = "--";
    document.getElementById("next-period").textContent = "Set in tracker";
    document.getElementById("days-until").textContent = "--";
}

function syncTrackerInputs() {
    const saved = getSavedCycleData();

    if (!saved) {
        return;
    }

    document.getElementById("date").value = saved.lastPeriod;
    document.getElementById("cycle").value = saved.cycleLength;
}

function showPage(page) {
    document.querySelectorAll(".page").forEach((section) => {
        section.classList.add("hidden");
    });

    document.getElementById(page).classList.remove("hidden");

    document.querySelectorAll(".nav-button[data-page]").forEach((button) => {
        button.classList.toggle("active", button.dataset.page === page);
    });

    if (page === "dashboard") {
        updateStats();
    }
}

function toggleTheme() {
    document.body.classList.toggle("light");
    localStorage.setItem("theme", document.body.classList.contains("light") ? "light" : "dark");
}

function updateStats() {
    const saved = getSavedCycleData();

    if (!saved) {
        resetDashboardStats();
        return;
    }

    const lastPeriodDate = parseDateInput(saved.lastPeriod);
    const cycleLength = saved.cycleLength;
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
}

const tips = [
    "Stay hydrated and maintain a balanced diet to support hormonal balance.",
    "Exercise regularly to reduce stress and improve circulation.",
    "Track your cycles to understand your body's patterns.",
    "Get enough sleep and aim for seven to nine hours each night.",
    "Consult a doctor if you experience irregular cycles or severe symptoms."
];

let tipIndex = 0;
setInterval(() => {
    tipIndex = (tipIndex + 1) % tips.length;
    document.getElementById("tip-text").textContent = tips[tipIndex];
}, 5000);

function calc() {
    const dateValue = document.getElementById("date").value;
    const cycle = Number(document.getElementById("cycle").value);
    const lastPeriodDate = parseDateInput(dateValue);
    const resultDate = document.getElementById("resultDate");
    const today = startOfDay(new Date());

    if (!lastPeriodDate || cycle < 21 || cycle > 35) {
        resultDate.classList.remove("hidden");
        resultDate.textContent = "Please enter a valid date and a cycle length between 21 and 35 days.";
        return;
    }

    if (lastPeriodDate > today) {
        resultDate.classList.remove("hidden");
        resultDate.textContent = "Last period date cannot be in the future.";
        return;
    }

    const nextPeriodDate = new Date(lastPeriodDate);
    nextPeriodDate.setDate(nextPeriodDate.getDate() + cycle);

    localStorage.setItem("lastPeriod", dateValue);
    localStorage.setItem("cycleLength", cycle);

    updateHistory();
    syncTrackerInputs();
    updateStats();

    resultDate.classList.remove("hidden");
    resultDate.innerHTML = `<strong>Next Period:</strong> ${formatDate(nextPeriodDate)}<br><span>Your dashboard has been updated.</span>`;
}

function updateHistory() {
    const history = JSON.parse(localStorage.getItem("history") || "[]");
    const lastPeriod = localStorage.getItem("lastPeriod");

    if (lastPeriod && !history.includes(lastPeriod)) {
        history.unshift(lastPeriod);
        localStorage.setItem("history", JSON.stringify(history));
    }

    const list = document.getElementById("history-list");

    if (!history.length) {
        list.innerHTML = "<li>No history yet. Save your cycle info to start tracking.</li>";
        return;
    }

    list.innerHTML = history
        .map((entry) => `<li>${formatDate(parseDateInput(entry))}</li>`)
        .join("");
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
        bmi < 10 || bmi > 50 ||
        cycleLength < 21 || cycleLength > 35 ||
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
        const progressColor =
            result.category === "Low Risk" ? "#22c55e" :
            result.category === "Medium Risk" ? "#f59e0b" :
            "#ef4444";

        document.getElementById("output").innerHTML = `
            <div class="progress-bar">
                <div class="progress" style="width:${result.risk_score}%; background:${progressColor}"></div>
            </div>
            <h2 style="text-align:center; margin-bottom:10px;">${result.risk_score}% Risk</h2>
            <h3 style="color:${result.color}; text-align:center; margin-bottom:15px;">${result.category}</h3>
            <div class="card" style="background:rgba(15, 23, 42, 0.55); padding:16px; border-radius:16px; margin-bottom:0;">
                <h4 style="color:#8b5cf6; margin-bottom:10px;">Recommendations</h4>
                <ul style="padding-left:18px;">${result.tips.map((tip) => `<li>${tip}</li>`).join("")}</ul>
            </div>
        `;
    } catch (error) {
        document.getElementById("output").textContent = "Error connecting to server.";
    } finally {
        document.getElementById("loading").classList.add("hidden");
    }
}

if (localStorage.getItem("theme") === "light") {
    document.body.classList.add("light");
}

syncTrackerInputs();
updateStats();
updateHistory();

/* ============================================
   Dashboard Page Script
   ============================================ */
var coins, energy;
// Declared, not implicit: modules run in strict mode, so an undeclared
// assignment here would throw before the value is ever used.
var economy = null;
// Authentication check
if (localStorage.getItem("userid") == null) {
    window.location.href = "login.html";
}

// Initialize music through the shell audio channel.
const audio = window.audioHandler;
if (localStorage.getItem("musicEnabled") !== "false") {
    audio?.play(sessionStorage.getItem("bgmtime") || 0);
}

// Update UI with user stats
function updateEconomy() {
    const raw = localStorage.getItem("economy");
    // The key is optional: a fresh account has nothing stored yet. Parsing used
    // to run unconditionally and threw every tick.
    if (raw) {
        try {
            economy = JSON.parse(atob(raw.split(".")[1] || ""));
        } catch {
            economy = null;
        }
    }

    const coinsEl = document.getElementById("coins");
    const energyEl = document.getElementById("energy");
    if (coinsEl) coinsEl.innerHTML = "🪙 " + (economy?.coins ?? 0) + "&nbsp;+";
    if (energyEl) energyEl.innerHTML = "🔋 " + (economy?.energy ?? 0) + "&nbsp;+";
}

// Update stats every second
setInterval(() => {
    updateEconomy();
}, 1000);

window.addEventListener("audio-state", (event) => {
    sessionStorage.setItem("bgmtime", event.detail.currentTime);
});

// Button event handlers
document.getElementById("map").addEventListener("click", function () {
    // Map functionality can be added here
    console.log("Map button clicked");
});

document.getElementById("manual").addEventListener("click", function () {
    // Manual/help functionality can be added here
    console.log("Manual button clicked");
});

document.getElementById("settings").addEventListener("click", function () {
    const popup = window.open(
        "settings.html",
        "SettingsPopup",
        "width=800,height=450,top=100,left=100,scrollbars=yes,resizable=yes"
    );
    if (!popup) {
        console.warn("Settings popup was blocked by the browser.");
    }
});

// Expose the top-level bindings so the other classic-era modules, which
// read each other by bare name, keep resolving through the global object.
Object.assign(window, { audio, coins, updateEconomy });

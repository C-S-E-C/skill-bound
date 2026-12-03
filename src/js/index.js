/* ============================================
   Index Page Script
   ============================================ */

// Store initial data
localStorage.setItem("visited", "yes");
localStorage.setItem(
    "secrets_server",
    "https://vdse.bdstatic.com//192d9a98d782d9c74c96f09db9378d93.mp4",
);
// Check WebSocket support
if ("WebSocket" in window) {
    if (isWeChat()) {
        alert(
            "Note: WeChat browser may not work properly with this application. It is highly recommended to use another browser to access it.\n\nPlease note: WeChat browser may not work properly with this application. It is highly recommended to use another browser to access it.",
        );
    }
} else {
    document.write(
        "Your browser does not support WebSockets. Please use a modern browser to access this application.\n\nYour browser does not support WebSockets. Please use a modern browser to access this application.",
    );
}

const warningDiv = document.getElementById("warning");
const startBtn = document.getElementById("start-game");
const audio = window.audioHandler;
const logoDiv = document.getElementById("syntropica-logo");
const loadedElements = document.getElementsByClassName("loaded");

function playMusic() {
    if (audio && localStorage.getItem("musicEnabled") !== "false") {
        audio.play(sessionStorage.getItem("bgmtime") || 0);
    }
}

let introStarted = false;
let introRevealed = false;

function startGame() {
    if (introStarted) return;
    introStarted = true;
    warningDiv.style.display = "none";
    playMusic();
    logoDiv.style.animationName = "blur-in-and-out";
    logoDiv.style.animationDuration = "3s";
    logoDiv.style.animationTimingFunction = "ease-in";
    logoDiv.style.animationFillMode = "forwards";
}

startBtn.onclick = startGame;

/**
 * Swap the logo for the title. Idempotent, because two things land here: the end
 * of the intro animation, and Escape.
 */
function revealTitle() {
    if (introRevealed) return;
    introRevealed = true;
    logoDiv.style.display = "none";
    Array.from(loadedElements).forEach((element) => {
        element.style.display = "block";
    });
    document.body.onclick = function () {
        window.location.href = "login.html";
    };
}

logoDiv.addEventListener("animationend", function (event) {
    // `animationend` bubbles, so an animation on any descendant would reach this
    // listener and end the intro early — that is what made the title appear while
    // the warning overlay was still up.
    if (event.target !== logoDiv) return;
    if (event.animationName !== "blur-in-and-out") return;
    revealTitle();
});

// Escape skips the intro animation.
window.addEventListener("keydown", function (event) {
    if (event.key !== "Escape" && event.key !== "Esc") return;
    if (!introStarted || introRevealed) return;
    revealTitle();
});

window.addEventListener("audio-state", (event) => {
    sessionStorage.setItem("bgmtime", event.detail.currentTime);
});

// Load WebSocket server configuration
fetch("/dynamic.json")
    .then((response) => response.json())
    .then((data) => {
        sessionStorage.setItem("ETServer", data.ETSever);
    })
    .catch((error) =>
        console.error("Failed to load dynamic configuration:", error),
    );

// Expose the top-level bindings so the other classic-era modules, which
// read each other by bare name, keep resolving through the global object.
Object.assign(window, { audio, loadedElements, logoDiv, playMusic, startBtn, startGame, warningDiv });

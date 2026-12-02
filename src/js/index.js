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

function startGame() {
    warningDiv.style.display = "none";
    playMusic();
    logoDiv.style.animationName = "blur-in-and-out";
    logoDiv.style.animationDuration = "3s";
    logoDiv.style.animationTimingFunction = "ease-in";
    logoDiv.style.animationFillMode = "forwards";
}

startBtn.onclick = startGame;

logoDiv.addEventListener("animationend", function () {
    console.log("Animation ended");
    logoDiv.style.display = "none";
    document.getElementById("syntropica-logo").style.display = "none";
    Array.from(document.getElementsByClassName("loaded")).forEach((element) => {
        element.style.display = "block";
    });
    document.body.onclick = function () {
        window.location.href = "login.html";
    };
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

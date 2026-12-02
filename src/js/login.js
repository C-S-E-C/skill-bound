/* ============================================
   Login Page Script
   ============================================ */

// Check user authentication and redirect
const userId = localStorage.getItem("userid");

if (!userId) {
    window.location.href = "signup.html";
} else {
    window.location.href = "dashboard.html";
}

// Expose the top-level bindings so the other classic-era modules, which
// read each other by bare name, keep resolving through the global object.
Object.assign(window, { userId });

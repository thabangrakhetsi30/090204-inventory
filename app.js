// Supabase Configuration
const SUPABASE_URL = "https://mlqsiijmnjzkrjvtfxik.supabase.co";
const SUPABASE_KEY = "sb_publishable_OR3skqyhll45YUeDgqBS4w_XTzAbyEK";
const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// Low-stock threshold (triggers pop-up on login when available <= LOW_STOCK_THRESHOLD)
const LOW_STOCK_THRESHOLD = 10;

// App State
let currentUser = null;
let currentProfile = null;
let nextAvailableBook = null;
let isManualIssue = false;
let cachedIssued = [];
let cachedStock = [];
let hasShownLoginStockAlert = false;

// Utility: Show status notification
function showAlert(message, type = "success") {
  const box = document.getElementById("alert-box");
  box.textContent = message;
  box.className = `alert-box ${type === "error" ? "alert-error" : "alert-success"}`;
  box.classList.remove("hidden");
  setTimeout(() => box.classList.add("hidden"), 4500);
}

// Utility: Format 2 letters + 7-digit serial
function formatControlNumber(prefix, serial) {
  return `${prefix.toUpperCase()}${String(serial).padStart(7, "0")}`;
}

// Utility: Extract clean display name (never duplicates email)
function getDisplayName(profile, fallbackEmail = "") {
  const name = (profile?.full_name || "").trim();
  const email = (profile?.email || fallbackEmail || "").trim();
  if (name && name.toLowerCase() !== email.toLowerCase()) {
    return name;
  }
  return email ? email.split("@")[0] : "User";
}

// Utility: Format timestamp for display
function formatTimestamp(isoString) {
  if (!isoString) return "";
  const dt = new Date(isoString);
  return Number.isNaN(dt.getTime()) ? isoString : dt.toLocaleString();
}

// Navigation Controller
function showScreen(screenId) {
  if (screenId === "screen-logs" && currentProfile?.role !== "admin") {
    showAlert("Only the admin can view or manage audit logs.", "error");
    return;
  }

  document.querySelectorAll(".screen").forEach((el) => el.classList.add("hidden"));
  document.getElementById(screenId).classList.remove("hidden");

  if (screenId === "screen-menu") {
    refreshDashboard();
  } else if (screenId === "screen-issue") {
    resetIssueScreen();
    loadNextSequentialBook();
  } else if (screenId === "screen-records") {
    loadAllRecords();
  } else if (screenId === "screen-admin") {
    loadAdminUsers();
  } else if (screenId === "screen-logs") {
    loadAuditLogs();
  }
}

// Auth & Session Bootstrapping
async function initAuth() {
  const { data: { session } } = await db.auth.getSession();
  if (session?.user) {
    await handleSignedIn(session.user);
  } else {
    showLoggedOut();
  }

  db.auth.onAuthStateChange(async (_event, session) => {
    if (session?.user) {
      await handleSignedIn(session.user);
    } else {
      showLoggedOut();
    }
  });
}

async function handleSignedIn(user) {
  const isNewSession = !currentUser || currentUser.id !== user.id;
  if (isNewSession) {
    hasShownLoginStockAlert = false;
  }

  currentUser = user;
  const { data: profile, error: profileError } = await db
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single();

  if (profileError || !profile) {
    showAlert(
      "Profile check fell back to secretary: " + (profileError?.message || "No profile row found"),
      "error"
    );
    currentProfile = { full_name: "", email: user.email, role: "secretary" };
  } else {
    currentProfile = profile;
  }

  document.getElementById("app-header").classList.remove("hidden");
  const displayName = getDisplayName(currentProfile, currentUser.email);
  const roleLabel = currentProfile.role === "admin" ? "admin" : "secretary";
  document.getElementById("user-badge").textContent = `${displayName} (${roleLabel})`;

  if (currentProfile.role === "admin") {
    document.getElementById("nav-admin-btn").classList.remove("hidden");
  } else {
    document.getElementById("nav-admin-btn").classList.add("hidden");
  }

  showScreen("screen-menu");
}

function showLoggedOut() {
  currentUser = null;
  currentProfile = null;
  hasShownLoginStockAlert = false;
  document.getElementById("modal-low-stock").classList.add("hidden");
  document.getElementById("app-header").classList.add("hidden");
  showScreen("screen-login");
}

// Low Stock Pop-Up Check on Login
function checkLowStockOnLogin(availableCount) {
  if (hasShownLoginStockAlert) return;
  hasShownLoginStockAlert = true;

  if (availableCount <= LOW_STOCK_THRESHOLD) {
    const titleEl = document.getElementById("low-stock-title");
    const msgEl = document.getElementById("low-stock-message");

    if (availableCount === 0) {
      titleEl.textContent = "Out of PYK Book Stock";
      msgEl.textContent =
        "You currently have 0 available PYK Membership Books in stock. Register new stock before issuing books.";
    } else {
      titleEl.textContent = "Low Stationery Stock Alert";
      msgEl.textContent = `Your PYK Membership Book stock is running low: only ${availableCount} available book${availableCount === 1 ? "" : "s"} left (alert threshold: ${LOW_STOCK_THRESHOLD}).`;
    }

    document.getElementById("modal-low-stock").classList.remove("hidden");
  }
}

document.getElementById("low-stock-receive-btn").addEventListener("click", () => {
  document.getElementById("modal-low-stock").classList.add("hidden");
  showScreen("screen-receive");
});

// Login & Logout Handlers
document.getElementById("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;
  const btn = document.getElementById("login-submit-btn");

  btn.disabled = true;
  btn.textContent = "Signing In...";

  const { error } = await db.auth.signInWithPassword({ email, password });
  btn.disabled = false;
  btn.textContent = "Sign In";

  if (error) {
    showAlert(error.message, "error");
  }
});

document.getElementById("logout-btn").addEventListener("click", async () => {
  await db.auth.signOut();
});

// Menu & Back Button Navigation
document.querySelectorAll("[data-nav]").forEach((btn) => {
  btn.addEventListener("click", () => showScreen(btn.dataset.nav));
});

// Dashboard Stock Counts & Next Book Banner
async function refreshDashboard() {
  const { data: books, error } = await db
    .from("received_books")
    .select("id, status, prefix, serial_number, control_number")
    .order("prefix", { ascending: true })
    .order("serial_number", { ascending: true });

  if (error) {
    showAlert("Could not load stock summary: " + error.message, "error");
    return;
  }

  const available = books.filter((b) => b.status === "available");
  const issued = books.filter((b) => b.status === "issued");
  const missing = books.filter((b) => b.status === "missing");

  document.getElementById("stat-available").textContent = available.length;
  document.getElementById("stat-issued").textContent = issued.length;
  document.getElementById("stat-missing").textContent = missing.length;

  nextAvailableBook = available[0] || null;
  document.getElementById("menu-next-book").textContent = nextAvailableBook
    ? nextAvailableBook.control_number
    : "No available books in stock";

  checkLowStockOnLogin(available.length);
}

// SCREEN 3: REGISTER RECEIVED STOCK
const receiveStatusSelect = document.getElementById("receive-status");
const receiveMissingGroup = document.getElementById("receive-missing-group");
const receiveMissingReason = document.getElementById("receive-missing-reason");

receiveStatusSelect.addEventListener("change", () => {
  const isMissing = receiveStatusSelect.value === "missing";
  receiveMissingGroup.classList.toggle("hidden", !isMissing);
  receiveMissingReason.required = isMissing;
});

document.getElementById("receive-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const itemType = document.getElementById("receive-item-type").value;
  const prefix = document.getElementById("receive-prefix").value.trim().toUpperCase();
  const startNum = parseInt(document.getElementById("receive-start").value.trim(), 10);
  const endNum = parseInt(document.getElementById("receive-end").value.trim(), 10);
  const status = receiveStatusSelect.value;
  const missingReason = status === "missing" ? receiveMissingReason.value.trim() : null;

  if (!/^[A-Z]{2}$/.test(prefix)) {
    showAlert("Enter exactly 2 letters (e.g. SC).", "error");
    return;
  }
  if (isNaN(startNum) || isNaN(endNum) || startNum > endNum) {
    showAlert("Starting number must be less than or equal to ending number.", "error");
    return;
  }
  if (endNum - startNum > 500) {
    showAlert("Please register up to 500 books per batch.", "error");
    return;
  }

  const rows = [];
  for (let num = startNum; num <= endNum; num++) {
    rows.push({
      item_type: itemType,
      prefix,
      serial_number: num,
      status,
      missing_reason: missingReason,
      logged_by: currentUser.id
    });
  }

  const btn = document.getElementById("receive-submit-btn");
  btn.disabled = true;
  btn.textContent = "Saving...";

  const { error } = await db.from("received_books").insert(rows);

  btn.disabled = false;
  btn.textContent = "Save Stock";

  if (error) {
    showAlert("Error saving stock (check for duplicate control numbers): " + error.message, "error");
    return;
  }

  showAlert(
    `Saved ${rows.length} PYK book(s) (${formatControlNumber(prefix, startNum)} to ${formatControlNumber(prefix, endNum)}).`
  );
  e.target.reset();
  receiveMissingGroup.classList.add("hidden");
  receiveMissingReason.required = false;
});

// SCREEN 4: ISSUE MEMBERSHIP BOOK
async function loadNextSequentialBook() {
  const display = document.getElementById("issue-auto-control");
  display.textContent = "Checking...";

  const { data, error } = await db
    .from("received_books")
    .select("*")
    .eq("status", "available")
    .order("prefix", { ascending: true })
    .order("serial_number", { ascending: true })
    .limit(1);

  if (error) {
    display.textContent = "Error loading";
    showAlert(error.message, "error");
    return;
  }

  nextAvailableBook = data?.[0] || null;
  display.textContent = nextAvailableBook
    ? nextAvailableBook.control_number
    : "No available books in stock";
}

function resetIssueScreen() {
  isManualIssue = false;
  document.getElementById("auto-book-box").classList.remove("hidden");
  document.getElementById("manual-book-box").classList.add("hidden");
  document.getElementById("issue-manual-prefix").required = false;
  document.getElementById("issue-manual-serial").required = false;
  document.getElementById("issue-form").reset();
}

document.getElementById("toggle-manual-btn").addEventListener("click", () => {
  isManualIssue = true;
  document.getElementById("auto-book-box").classList.add("hidden");
  document.getElementById("manual-book-box").classList.remove("hidden");
  document.getElementById("issue-manual-prefix").required = true;
  document.getElementById("issue-manual-serial").required = true;
});

document.getElementById("cancel-manual-btn").addEventListener("click", () => {
  isManualIssue = false;
  document.getElementById("manual-book-box").classList.add("hidden");
  document.getElementById("auto-book-box").classList.remove("hidden");
  document.getElementById("issue-manual-prefix").required = false;
  document.getElementById("issue-manual-serial").required = false;
});

document.getElementById("issue-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const surnameInitials = document.getElementById("issue-surname").value.trim();
  const membershipNumber = document.getElementById("issue-membership").value.trim();
  const contactNumber = document.getElementById("issue-contact").value.trim();

  const btn = document.getElementById("issue-submit-btn");
  btn.disabled = true;
  btn.textContent = "Issuing Book...";

  try {
    let targetBook = null;

    if (!isManualIssue) {
      if (!nextAvailableBook) {
        throw new Error("No available PYK books in stock. Register received stock first.");
      }
      targetBook = nextAvailableBook;
    } else {
      const prefix = document.getElementById("issue-manual-prefix").value.trim().toUpperCase();
      const serialStr = document.getElementById("issue-manual-serial").value.trim();
      const serialNum = parseInt(serialStr, 10);

      if (!/^[A-Z]{2}$/.test(prefix) || !/^\d{1,7}$/.test(serialStr)) {
        throw new Error("Manual control number must be 2 letters and up to 7 digits.");
      }

      const controlNumber = formatControlNumber(prefix, serialNum);
      const { data: existingBook, error: findErr } = await db
        .from("received_books")
        .select("*")
        .eq("control_number", controlNumber)
        .maybeSingle();

      if (findErr) throw findErr;

      if (existingBook) {
        if (existingBook.status === "issued") {
          throw new Error(`Book ${controlNumber} has already been issued.`);
        }
        targetBook = existingBook;
      } else {
        const { data: newlyRegistered, error: regErr } = await db
          .from("received_books")
          .insert({
            item_type: "PYK Book",
            prefix,
            serial_number: serialNum,
            status: "available",
            logged_by: currentUser.id
          })
          .select()
          .single();

        if (regErr) throw regErr;
        targetBook = newlyRegistered;
      }
    }

    const { error: issueErr } = await db.from("issued_books").insert({
      book_id: targetBook.id,
      control_number: targetBook.control_number,
      surname_initials: surnameInitials,
      membership_number: membershipNumber,
      contact_number: contactNumber,
      price: 90.0,
      issued_by: currentUser.id
    });

    if (issueErr) throw issueErr;

    showAlert(`PYK Book ${targetBook.control_number} issued to ${surnameInitials} (R90).`);
    resetIssueScreen();
    await loadNextSequentialBook();
  } catch (err) {
    showAlert(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "Confirm & Issue Book (R90)";
  }
});

// SCREEN 5: VIEW & EDIT RECORDS
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");

    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    document.getElementById(btn.dataset.tab).classList.remove("hidden");
  });
});

document.getElementById("records-search").addEventListener("input", renderFilteredRecords);

async function loadAllRecords() {
  const [issuedRes, stockRes] = await Promise.all([
    db.from("issued_books").select("*").order("control_number", { ascending: true }),
    db
      .from("received_books")
      .select("*")
      .order("prefix", { ascending: true })
      .order("serial_number", { ascending: true })
  ]);

  if (issuedRes.error) showAlert(issuedRes.error.message, "error");
  if (stockRes.error) showAlert(stockRes.error.message, "error");

  cachedIssued = issuedRes.data || [];
  cachedStock = stockRes.data || [];
  renderFilteredRecords();
}

function renderFilteredRecords() {
  const q = document.getElementById("records-search").value.trim().toLowerCase();

  // Render Issued Books
  const issuedContainer = document.getElementById("issued-list");
  const filteredIssued = cachedIssued.filter(
    (item) =>
      item.control_number.toLowerCase().includes(q) ||
      item.surname_initials.toLowerCase().includes(q) ||
      item.membership_number.toLowerCase().includes(q)
  );

  issuedContainer.innerHTML = filteredIssued.length
    ? filteredIssued
        .map(
          (item) => `
        <div class="record-item">
          <div class="record-main">
            <div class="record-title">${item.control_number} &mdash; ${escapeHtml(item.surname_initials)}</div>
            <div class="muted-text">Member #: ${escapeHtml(item.membership_number)} | Contact: ${escapeHtml(item.contact_number)}</div>
          </div>
          <button type="button" class="btn btn-outline btn-sm" onclick="openEditIssued(${item.id})">Edit</button>
        </div>`
        )
        .join("")
    : `<p class="muted-text">No issued books found.</p>`;

  // Render Received Stock
  const stockContainer = document.getElementById("stock-list");
  const filteredStock = cachedStock.filter((item) =>
    item.control_number.toLowerCase().includes(q)
  );

  stockContainer.innerHTML = filteredStock.length
    ? filteredStock
        .map(
          (item) => `
        <div class="record-item">
          <div class="record-main">
            <div class="record-title">
              ${item.control_number}
              <span class="pill pill-${item.status}">${item.status}</span>
            </div>
            ${
              item.status === "missing" && item.missing_reason
                ? `<div class="muted-text">Reason: ${escapeHtml(item.missing_reason)}</div>`
                : ""
            }
          </div>
          <button type="button" class="btn btn-outline btn-sm" onclick="openEditStock(${item.id})">Edit</button>
        </div>`
        )
        .join("")
    : `<p class="muted-text">No stock records found.</p>`;
}

// Edit Modal: Issued Book
window.openEditIssued = function (id) {
  const item = cachedIssued.find((r) => r.id === id);
  if (!item) return;

  document.getElementById("edit-issued-id").value = item.id;
  document.getElementById("edit-issued-control").value = item.control_number;
  document.getElementById("edit-issued-surname").value = item.surname_initials;
  document.getElementById("edit-issued-membership").value = item.membership_number;
  document.getElementById("edit-issued-contact").value = item.contact_number;
  document.getElementById("modal-edit-issued").classList.remove("hidden");
};

document.getElementById("edit-issued-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = parseInt(document.getElementById("edit-issued-id").value, 10);
  const newControl = document.getElementById("edit-issued-control").value.trim().toUpperCase();
  const surnameInitials = document.getElementById("edit-issued-surname").value.trim();
  const membershipNumber = document.getElementById("edit-issued-membership").value.trim();
  const contactNumber = document.getElementById("edit-issued-contact").value.trim();

  if (!/^[A-Z]{2}\d{7}$/.test(newControl)) {
    showAlert("Control number must be 2 letters followed by 7 digits (e.g. SC1234567).", "error");
    return;
  }

  const { data: targetBook, error: bookErr } = await db
    .from("received_books")
    .select("*")
    .eq("control_number", newControl)
    .maybeSingle();

  if (bookErr || !targetBook) {
    showAlert(`Control number ${newControl} does not exist in Received Stock.`, "error");
    return;
  }

  const currentRecord = cachedIssued.find((r) => r.id === id);
  if (targetBook.id !== currentRecord.book_id && targetBook.status !== "available") {
    showAlert(`Control number ${newControl} is currently marked as ${targetBook.status}.`, "error");
    return;
  }

  const { error } = await db
    .from("issued_books")
    .update({
      book_id: targetBook.id,
      control_number: targetBook.control_number,
      surname_initials: surnameInitials,
      membership_number: membershipNumber,
      contact_number: contactNumber
    })
    .eq("id", id);

  if (error) {
    showAlert("Failed to update issued book: " + error.message, "error");
    return;
  }

  document.getElementById("modal-edit-issued").classList.add("hidden");
  showAlert("Issued book record updated.");
  await loadAllRecords();
});

// Edit Modal: Received Stock
const editStockStatus = document.getElementById("edit-stock-status");
const editStockReasonGroup = document.getElementById("edit-stock-reason-group");

editStockStatus.addEventListener("change", () => {
  editStockReasonGroup.classList.toggle("hidden", editStockStatus.value !== "missing");
});

window.openEditStock = function (id) {
  const item = cachedStock.find((r) => r.id === id);
  if (!item) return;

  document.getElementById("edit-stock-id").value = item.id;
  document.getElementById("edit-stock-prefix").value = item.prefix;
  document.getElementById("edit-stock-serial").value = String(item.serial_number).padStart(7, "0");
  editStockStatus.value = item.status;
  document.getElementById("edit-stock-reason").value = item.missing_reason || "";
  editStockReasonGroup.classList.toggle("hidden", item.status !== "missing");
  document.getElementById("modal-edit-stock").classList.remove("hidden");
};

document.getElementById("edit-stock-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const id = parseInt(document.getElementById("edit-stock-id").value, 10);
  const prefix = document.getElementById("edit-stock-prefix").value.trim().toUpperCase();
  const serialNum = parseInt(document.getElementById("edit-stock-serial").value.trim(), 10);
  const status = editStockStatus.value;
  const reason = status === "missing" ? document.getElementById("edit-stock-reason").value.trim() : null;

  if (!/^[A-Z]{2}$/.test(prefix) || isNaN(serialNum)) {
    showAlert("Enter valid 2 letters and 7 digits.", "error");
    return;
  }

  const { error } = await db
    .from("received_books")
    .update({
      prefix,
      serial_number: serialNum,
      status,
      missing_reason: reason
    })
    .eq("id", id);

  if (error) {
    showAlert("Failed to update stock entry: " + error.message, "error");
    return;
  }

  const newControl = formatControlNumber(prefix, serialNum);
  await db.from("issued_books").update({ control_number: newControl }).eq("book_id", id);

  document.getElementById("modal-edit-stock").classList.add("hidden");
  showAlert("Stock record updated.");
  await loadAllRecords();
});

// Close Modals
document.querySelectorAll("[data-close-modal]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.getElementById(btn.dataset.closeModal).classList.add("hidden");
  });
});

// SCREEN 6: ADMIN PANEL (Displays: 1. Full Name, 2. Email, 3. Role)
async function loadAdminUsers() {
  const container = document.getElementById("users-list");
  const { data: users, error } = await db
    .from("profiles")
    .select("*")
    .order("created_at", { ascending: true });

  if (error) {
    showAlert(error.message, "error");
    return;
  }

  container.innerHTML = users
    .map((u) => {
      const name = getDisplayName(u, u.email);
      return `
      <div class="record-item">
        <div class="record-main">
          <div class="record-title">${escapeHtml(name)}</div>
          <div class="muted-text">Email: ${escapeHtml(u.email)}</div>
          <div class="muted-text">Role: <strong>${escapeHtml(u.role)}</strong></div>
        </div>
        ${
          u.id !== currentUser.id
            ? `<button type="button" class="btn btn-outline btn-sm" onclick="toggleUserRole('${u.id}', '${u.role}')">
                Make ${u.role === "admin" ? "secretary" : "admin"}
              </button>`
            : `<span class="pill pill-issued">You</span>`
        }
      </div>`;
    })
    .join("");
}

window.toggleUserRole = async function (userId, currentRole) {
  const nextRole = currentRole === "admin" ? "secretary" : "admin";
  const { error } = await db.from("profiles").update({ role: nextRole }).eq("id", userId);

  if (error) {
    showAlert(error.message, "error");
    return;
  }

  showAlert(`User role updated to ${nextRole}.`);
  await loadAdminUsers();
};

// SCREEN 7: AUDIT LOG VIEWER & DELETER (Admin Only)
async function loadAuditLogs() {
  if (currentProfile?.role !== "admin") return;

  const container = document.getElementById("audit-logs-list");
  container.innerHTML = `<p class="muted-text">Loading logs...</p>`;

  const { data: logs, error } = await db
    .from("audit_logs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);

  if (error) {
    showAlert("Could not load audit logs: " + error.message, "error");
    container.innerHTML = `<p class="muted-text">Unable to load audit logs.</p>`;
    return;
  }

  if (!logs || logs.length === 0) {
    container.innerHTML = `<p class="muted-text">No audit log entries recorded yet.</p>`;
    return;
  }

  container.innerHTML = logs
    .map(
      (entry) => `
      <div class="record-item">
        <div class="record-main">
          <div class="record-title">
            ${escapeHtml(entry.record_summary)}
            <span class="pill pill-issued">${escapeHtml(entry.action_type)}</span>
          </div>
          <div class="muted-text">By: <strong>${escapeHtml(entry.actor_name)}</strong> (${escapeHtml(entry.actor_email)}) &bull; ${escapeHtml(entry.actor_role)}</div>
          <div class="muted-text">${escapeHtml(formatTimestamp(entry.created_at))}</div>
        </div>
        <button type="button" class="btn btn-outline btn-sm" onclick="deleteAuditLog(${entry.id})">Delete</button>
      </div>`
    )
    .join("");
}

window.deleteAuditLog = async function (logId) {
  if (currentProfile?.role !== "admin") return;

  const { error } = await db.from("audit_logs").delete().eq("id", logId);
  if (error) {
    showAlert("Failed to delete log entry: " + error.message, "error");
    return;
  }

  showAlert("Audit log entry deleted.");
  await loadAuditLogs();
};

document.getElementById("clear-all-logs-btn").addEventListener("click", async () => {
  if (currentProfile?.role !== "admin") return;

  const { error } = await db.from("audit_logs").delete().gte("id", 0);
  if (error) {
    showAlert("Failed to clear audit logs: " + error.message, "error");
    return;
  }

  showAlert("All audit logs deleted.");
  await loadAuditLogs();
});

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Start App
initAuth();

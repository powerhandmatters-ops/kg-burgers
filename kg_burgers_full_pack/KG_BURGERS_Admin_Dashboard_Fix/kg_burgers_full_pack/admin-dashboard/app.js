/* =========================================================
   KG BURGERS - ADMIN DASHBOARD
   Supabase + Google Maps + Driver GPS + FCM
   ========================================================= */

const CFG = window.KG_CONFIG || {};
const $ = id => document.getElementById(id);

if (!window.supabase || !CFG.supabaseUrl || !CFG.supabasePublishableKey) {
  alert("Supabase config.js is missing or incomplete.");
}

const db = window.supabase.createClient(
  CFG.supabaseUrl,
  CFG.supabasePublishableKey
);

let currentAdmin = null;
let map = null;
let customerMap = null;
let gpsHistoryMap = null;
let gpsHistoryPath = null;
let gpsHistoryMarker = null;
let customerMarker = null;
let liveMarkers = {};
let dashboardTimer = null;

function message(id, text, error = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = text || "";
  el.style.color = error ? "#ff6464" : "#d5ad55";
}

function value(id) {
  return $(id)?.value?.trim() || "";
}

function numberValue(id) {
  return Number(value(id) || 0);
}

function money(amount) {
  return "Rs. " + Number(amount || 0).toLocaleString("en-LK", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

function escapeHTML(input) {
  return String(input ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#039;"
  })[c]);
}

function dateTime(input) {
  if (!input) return "-";
  const d = new Date(input);
  return isNaN(d.getTime()) ? input : d.toLocaleString();
}

function today() {
  const d = new Date();
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function setButtonLoading(id, loading, text = "Please wait...") {
  const el = $(id);
  if (!el) return;
  if (loading) {
    el.dataset.originalText = el.textContent;
    el.disabled = true;
    el.textContent = text;
  } else {
    el.disabled = false;
    el.textContent = el.dataset.originalText || el.textContent;
  }
}

async function adminCheck() {
  const { data: { user }, error } = await db.auth.getUser();
  if (error || !user) throw new Error("Please login again.");

  const { data: profile, error: profileError } = await db
    .from("profiles")
    .select("id,full_name,role,is_active")
    .eq("id", user.id)
    .maybeSingle();

  if (profileError) throw profileError;

  if (!profile || profile.role !== "admin" || !profile.is_active) {
    await db.auth.signOut();
    throw new Error("Admin access denied.");
  }

  currentAdmin = profile;
  if ($("adminName")) $("adminName").textContent = profile.full_name || "Administrator";
  return profile;
}

function showLogin() {
  if ($("loginCard")) $("loginCard").style.display = "grid";
  if ($("dashboard")) $("dashboard").style.display = "none";
}

function showDashboard() {
  if ($("loginCard")) $("loginCard").style.display = "none";
  if ($("dashboard")) $("dashboard").style.display = "flex";
}

function setTodayDefaults() {
  ["fromDate", "toDate", "accountsDate", "expenseFrom",
   "expenseTo", "historyFrom", "historyTo"].forEach(id => {
    if ($(id) && !$(id).value) $(id).value = today();
  });
}

/* LOGIN */

async function loginAdmin() {
  message("message", "");
  const email = value("email");
  const password = value("password");

  if (!email || !password) {
    message("message", "Enter email and password.", true);
    return;
  }

  setButtonLoading("loginBtn", true, "Signing in...");

  try {
    const { error } = await db.auth.signInWithPassword({ email, password });
    if (error) throw error;

    await adminCheck();
    showDashboard();
    await refreshDashboard();
    await populateHistoryDrivers();
    startAutoRefresh();
  } catch (e) {
    await db.auth.signOut();
    currentAdmin = null;
    showLogin();
    message("message", e.message || "Login failed.", true);
  } finally {
    setButtonLoading("loginBtn", false);
  }
}

async function logoutAdmin() {
  stopAutoRefresh();
  await db.auth.signOut();
  currentAdmin = null;
  showLogin();
}

async function restoreAdminSession() {
  try {
    const { data: { session } } = await db.auth.getSession();
    if (!session) {
      showLogin();
      return;
    }
    await adminCheck();
    showDashboard();
    await refreshDashboard();
    await populateHistoryDrivers();
    startAutoRefresh();
  } catch (e) {
    console.error("Session restore:", e);
    await db.auth.signOut();
    currentAdmin = null;
    showLogin();
  }
}

/* NAVIGATION */

function showSection(name) {
  document.querySelectorAll(".page-section").forEach(section => {
    section.classList.toggle("active", section.id === "section-" + name);
  });

  document.querySelectorAll(".nav-link").forEach(button => {
    button.classList.toggle("active", button.dataset.section === name);
  });

  const titles = {
    overview: "Overview", drivers: "Drivers", deliveries: "Deliveries",
    payments: "Payments", accounts: "Daily Accounts",
    handovers: "Cash Handovers", expenses: "Driver Expenses",
    tracking: "Live Tracking", history: "GPS History",
    archive: "Archived Orders"
  };

  if ($("pageTitle")) $("pageTitle").textContent = titles[name] || "Dashboard";

  if (name === "tracking") {
    setTimeout(() => {
      if (map && google?.maps) google.maps.event.trigger(map, "resize");
      loadLiveGPS().catch(console.error);
    }, 100);
  }

  if (name === "history") {
    setTimeout(() => {
      if (gpsHistoryMap && google?.maps) {
        google.maps.event.trigger(gpsHistoryMap, "resize");
      }
    }, 100);
  }
}

/* DASHBOARD */

async function refreshDashboard() {
  if (!currentAdmin) return;

  try {
    await adminCheck();
    await Promise.allSettled([
      loadStats(), loadDrivers(), loadDeliveries(),
      loadArchivedDeliveries(), loadDailyAccounts(),
      loadHandoverList(), loadLiveGPS()
    ]);
  } catch (e) {
    console.error("Dashboard refresh:", e);
  }
}

function startAutoRefresh() {
  stopAutoRefresh();
  dashboardTimer = setInterval(() => {
    if (!currentAdmin) return;
    loadStats().catch(console.error);
    loadDeliveries().catch(console.error);
    loadLiveGPS().catch(console.error);
  }, 20000);
}

function stopAutoRefresh() {
  if (dashboardTimer) clearInterval(dashboardTimer);
  dashboardTimer = null;
}

async function loadStats() {
  const [drivers, active, deliveries, todayDeliveries] = await Promise.all([
    db.from("drivers").select("id", { count: "exact", head: true }),
    db.from("drivers").select("id", { count: "exact", head: true }).eq("is_active", true),
    db.from("deliveries").select("id", { count: "exact", head: true }).is("archived_at", null),
    db.from("deliveries").select("id", { count: "exact", head: true })
      .gte("created_at", today() + "T00:00:00").is("archived_at", null)
  ]);

  [drivers, active, deliveries, todayDeliveries].forEach(r => {
    if (r.error) throw r.error;
  });

  if ($("driverCount")) $("driverCount").textContent = drivers.count ?? 0;
  if ($("activeCount")) $("activeCount").textContent = active.count ?? 0;
  if ($("deliveryCount")) $("deliveryCount").textContent = deliveries.count ?? 0;
  if ($("todayCount")) $("todayCount").textContent = todayDeliveries.count ?? 0;
}

/* DRIVER ID LOOKUP
   gps_locations, duty_sessions and driver_expenses use drivers.id.
   profiles.id is reached through drivers.profile_id.
*/

async function getDriverNames(driverIds) {
  const ids = [...new Set((driverIds || []).filter(Boolean))];
  if (!ids.length) return {};

  const { data: drivers, error } = await db
    .from("drivers").select("id,profile_id").in("id", ids);

  if (error) throw error;

  const profileIds = [...new Set((drivers || []).map(d => d.profile_id).filter(Boolean))];

  const { data: profiles, error: profileError } = profileIds.length
    ? await db.from("profiles").select("id,full_name").in("id", profileIds)
    : { data: [], error: null };

  if (profileError) throw profileError;

  const profileNames = Object.fromEntries(
    (profiles || []).map(p => [p.id, p.full_name])
  );

  return Object.fromEntries(
    (drivers || []).map(d => [d.id, profileNames[d.profile_id] || "Driver"])
  );
}

/* DRIVERS */

async function loadDrivers() {
  const list = $("driversList");
  if (!list) return;

  const { data: drivers, error } = await db.from("drivers")
    .select("id,profile_id,vehicle_id,is_active,created_at")
    .order("created_at", { ascending: false });

  if (error) throw error;

  const profileIds = [...new Set((drivers || []).map(d => d.profile_id).filter(Boolean))];
  const vehicleIds = [...new Set((drivers || []).map(d => d.vehicle_id).filter(Boolean))];

  const [profilesResult, vehiclesResult] = await Promise.all([
    profileIds.length
      ? db.from("profiles").select("id,full_name,phone,is_active").in("id", profileIds)
      : Promise.resolve({ data: [], error: null }),
    vehicleIds.length
      ? db.from("vehicles").select("id,registration_no,vehicle_type").in("id", vehicleIds)
      : Promise.resolve({ data: [], error: null })
  ]);

  if (profilesResult.error) throw profilesResult.error;
  if (vehiclesResult.error) throw vehiclesResult.error;

  const profiles = Object.fromEntries((profilesResult.data || []).map(p => [p.id, p]));
  const vehicles = Object.fromEntries((vehiclesResult.data || []).map(v => [v.id, v]));

  list.innerHTML = (drivers || []).map(d => {
    const p = profiles[d.profile_id] || {};
    const v = vehicles[d.vehicle_id] || {};
    const active = !!(d.is_active && p.is_active);

    return `
      <article class="driver-card">
        <div class="card-top">
          <h3>${escapeHTML(p.full_name || "Driver")}</h3>
          <span class="status ${active ? "status-active" : "status-inactive"}">${active ? "ACTIVE" : "INACTIVE"}</span>
        </div>
        <p>Phone: ${escapeHTML(p.phone || "-")}</p>
        <p>Vehicle: ${escapeHTML(v.registration_no || "-")}</p>
        <p>Type: ${escapeHTML(v.vehicle_type || "-")}</p>
        <button class="btn ${active ? "danger" : "secondary"}"
          onclick="changeDriverStatus('${d.id}',${!active})">
          ${active ? "Deactivate Driver" : "Activate Driver"}
        </button>
      </article>`;
  }).join("") || "<p>No drivers registered.</p>";

  const select = $("driverSelect");
  if (select) {
    const current = select.value;
    const activeDrivers = (drivers || []).filter(d =>
      d.is_active && profiles[d.profile_id]?.is_active
    );

    select.innerHTML = '<option value="">Select Driver</option>' +
      activeDrivers.map(d =>
        `<option value="${d.id}">${escapeHTML(profiles[d.profile_id]?.full_name || "Driver")}</option>`
      ).join("");

    if (activeDrivers.some(d => d.id === current)) select.value = current;
  }
}

async function addDriver() {
  message("driverMessage", "");

  const body = {
    full_name: value("driverName"),
    phone: value("driverPhone"),
    email: value("driverEmail"),
    password: value("driverPassword"),
    registration_no: value("vehicleRegistration"),
    vehicle_type: value("vehicleType"),
    preferred_language: value("driverLanguage") || "en"
  };

  if (!body.full_name || !body.phone || !body.email || !body.password ||
      !body.registration_no || !body.vehicle_type) {
    message("driverMessage", "Please fill all required fields.", true);
    return;
  }

  setButtonLoading("addDriverBtn", true, "Creating driver...");

  try {
    const { data, error } = await db.functions.invoke("create-driver", { body });
    if (error) throw error;
    if (data?.error) throw new Error(data.error);

    message("driverMessage", "Driver created successfully.");

    ["driverName", "driverPhone", "driverEmail", "driverPassword",
     "vehicleRegistration"].forEach(id => { if ($(id)) $(id).value = ""; });

    await Promise.all([loadDrivers(), loadStats()]);
  } catch (e) {
    message("driverMessage", e.message || "Driver creation failed.", true);
  } finally {
    setButtonLoading("addDriverBtn", false);
  }
}

async function changeDriverStatus(driverId, active) {
  const action = active ? "activate" : "deactivate";
  if (!confirm(`Are you sure you want to ${action} this driver?`)) return;

  try {
    const { data, error } = await db.functions.invoke("set-driver-status", {
      body: { driver_id: driverId, is_active: active }
    });

    if (error) throw error;
    if (data?.error) throw new Error(data.error);

    await Promise.all([loadDrivers(), loadStats()]);
    alert(`Driver ${action}d successfully.`);
  } catch (e) {
    alert(e.message || "Could not update driver status.");
  }
}

/* GOOGLE MAPS */

function mapStyles() {
  return [
    { elementType: "geometry", stylers: [{ color: "#171717" }] },
    { elementType: "labels.text.fill", stylers: [{ color: "#d4c7a1" }] },
    { elementType: "labels.text.stroke", stylers: [{ color: "#171717" }] },
    { featureType: "road", elementType: "geometry", stylers: [{ color: "#35302a" }] },
    { featureType: "water", elementType: "geometry", stylers: [{ color: "#101d25" }] },
    { featureType: "poi", elementType: "labels", stylers: [{ visibility: "off" }] }
  ];
}


function setCustomerLocation(lat, lng, zoom = 17) {
  lat = Number(lat);
  lng = Number(lng);

  if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
      lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new Error("Invalid map coordinates.");
  }

  if (!window.google?.maps || !customerMap) {
    throw new Error("Google Maps is not ready yet. Please try again.");
  }

  const position = { lat, lng };

  if ($("customerLatitude")) $("customerLatitude").value = lat.toFixed(6);
  if ($("customerLongitude")) $("customerLongitude").value = lng.toFixed(6);

  customerMap.setCenter(position);
  customerMap.setZoom(zoom);

  if (customerMarker) customerMarker.setMap(null);

  customerMarker = new google.maps.Marker({
    position,
    map: customerMap,
    title: "Customer Location",
    animation: google.maps.Animation.DROP
  });
}

function initCustomerMap() {
  const el = $("customerMap");
  if (!el || !window.google?.maps || customerMap) return;

  customerMap = new google.maps.Map(el, {
    center: { lat: 6.9271, lng: 79.8612 },
    zoom: 12,
    mapTypeControl: false,
    streetViewControl: false,
    styles: mapStyles()
  });

  customerMap.addListener("click", event => {
    setCustomerLocation(
      event.latLng.lat(),
      event.latLng.lng()
    );
  });
}


function extractCoordinatesFromText(text) {
  if (!text) return null;

  const decoded = decodeURIComponent(
    String(text).replace(/&amp;/g, "&")
  );

  // Google Maps URL format: @latitude,longitude,zoom
  let match = decoded.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
  if (match) return { lat: Number(match[1]), lng: Number(match[2]) };

  // Google Maps place format: !3dLAT!4dLNG
  match = decoded.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (match) return { lat: Number(match[1]), lng: Number(match[2]) };

  // Coordinates in URL query parameters
  try {
    const url = new URL(decoded);
    const params = url.searchParams;

    for (const key of ["q", "query", "destination", "ll", "center"]) {
      const value = params.get(key);
      if (!value) continue;

      const coordinateMatch = value.match(
        /(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/
      );

      if (coordinateMatch) {
        return {
          lat: Number(coordinateMatch[1]),
          lng: Number(coordinateMatch[2])
        };
      }
    }
  } catch (_) {
    // The input may be plain coordinates rather than a URL.
  }

  // Plain coordinates: 6.9271, 79.8612
  match = decoded.match(
    /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/
  );

  if (match) return { lat: Number(match[1]), lng: Number(match[2]) };

  return null;
}

function applyCustomerLocationLink() {
  const link = value("customerLocationLink");
  const status = $("locationLinkMessage");

  if (!link) {
    if (status) {
      status.textContent = "Please paste the customer's Google Maps link.";
      status.style.color = "#ff6464";
    }
    return;
  }

  const coordinates = extractCoordinatesFromText(link);

  if (!coordinates) {
    if (status) {
      status.textContent =
        "Coordinates not found. Please paste the full Google Maps link or latitude, longitude.";
      status.style.color = "#ff6464";
    }
    return;
  }

  try {
    setCustomerLocation(coordinates.lat, coordinates.lng);

    if (status) {
      status.textContent =
        "Customer location selected successfully.";
      status.style.color = "#2ecc71";
    }
  } catch (error) {
    if (status) {
      status.textContent = error.message;
      status.style.color = "#ff6464";
    }
  }
}


function initGoogleMaps() {
  if (!window.google?.maps) return;

  initCustomerMap();

  const mapEl = $("map");
  if (mapEl && !map) {
    map = new google.maps.Map(mapEl, {
      center: { lat: 6.9271, lng: 79.8612 },
      zoom: 12,
      styles: mapStyles()
    });
  }

  if ($("historyMap") && !gpsHistoryMap) {
    gpsHistoryMap = new google.maps.Map($("historyMap"), {
      center: { lat: 6.9271, lng: 79.8612 },
      zoom: 12,
      styles: mapStyles()
    });
  }

  if (currentAdmin) loadLiveGPS().catch(console.error);
}

window.initGoogleMaps = initGoogleMaps;

/* CREATE DELIVERY */

async function createDelivery() {
  message("deliveryMessage", "");

  const driverId = value("driverSelect");
  const customerName = value("customerName");
  const customerPhone = value("customerPhone");
  const address = value("deliveryAddress");
  const amount = numberValue("deliveryAmount");

  if (!driverId || !customerName || !customerPhone || !address) {
    message("deliveryMessage", "Please fill customer details and select a driver.", true);
    return;
  }

  if (!Number.isFinite(amount) || amount < 0) {
    message("deliveryMessage", "Enter a valid delivery amount.", true);
    return;
  }

  const lat = value("customerLatitude");
  const lng = value("customerLongitude");

  const delivery = {
    customer_name: customerName,
    customer_phone: customerPhone,
    delivery_address: address,
    notes: value("deliveryNotes") || null,
    amount,
    driver_id: driverId,
    created_by: currentAdmin.id,
    status: "assigned",
    payment_status: amount === 0 ? "paid" : "pending",
    collected_amount: 0,
    customer_latitude: lat ? Number(lat) : null,
    customer_longitude: lng ? Number(lng) : null,
    expected_delivery_at: value("expectedDeliveryAt")
      ? new Date(value("expectedDeliveryAt")).toISOString() : null,
    is_test: $("isTestDelivery")?.checked || false,
    assigned_at: new Date().toISOString()
  };

  setButtonLoading("createDelivery", true, "Creating...");

  try {
    const { data, error } = await db.from("deliveries")
      .insert(delivery).select("id").single();

    if (error) throw error;

    let resultMessage = "Delivery created and assigned.";

    try {
      const { data: notifyData, error: notifyError } =
        await db.functions.invoke("notify-driver", {
          body: { delivery_id: data.id }
        });

      if (notifyError || notifyData?.error) {
        console.error("Notification error:", notifyError || notifyData);
        resultMessage += " Notification could not be sent; check FCM configuration.";
      } else {
        resultMessage += " Driver notification sent.";
      }
    } catch (notifyError) {
      console.error("FCM notification:", notifyError);
      resultMessage += " Notification failed; check Edge Function logs.";
    }

    message("deliveryMessage", resultMessage);

    ["customerName", "customerPhone", "deliveryAddress", "deliveryAmount",
 "expectedDeliveryAt", "deliveryNotes", "customerLatitude",
 "customerLongitude", "customerLocationLink"].forEach(id => {
   if ($(id)) $(id).value = "";
 });

if ($("locationLinkMessage")) {
  $("locationLinkMessage").textContent =
    "Paste the customer's Google Maps link here.";
  $("locationLinkMessage").style.color = "";
}

    if ($("isTestDelivery")) $("isTestDelivery").checked = false;
    if (customerMarker) customerMarker.setMap(null);
    customerMarker = null;

    await Promise.all([loadDeliveries(), loadStats()]);
  } catch (e) {
    message("deliveryMessage", e.message || "Delivery creation failed.", true);
  } finally {
    setButtonLoading("createDelivery", false);
  }
}

/* DELIVERY LIST / ARCHIVE */

function deliveryCard(d, archived = false) {
  return `
    <article class="delivery-card">
      <div class="card-top"><h3>${escapeHTML(d.customer_name || "Customer")}</h3>
      <span class="status">${escapeHTML(d.status || "assigned")}</span></div>
      <p>Phone: ${escapeHTML(d.customer_phone || "-")}</p>
      <p>${escapeHTML(d.delivery_address || "")}</p>
      <p>Amount: ${money(d.amount)} · Collected: ${money(d.collected_amount)}</p>
      <p>Payment: ${escapeHTML(d.payment_status || "pending")}</p>
      <p>${d.is_test ? "TEST DELIVERY" : "REAL DELIVERY"}</p>
      ${archived
        ? `<p>Archived: ${dateTime(d.archived_at)}</p><button class="btn secondary" onclick="restoreDelivery('${d.id}')">Restore Order</button>`
        : `<button class="btn danger" onclick="archiveDelivery('${d.id}')">Archive Order</button>`}
    </article>`;
}

async function loadDeliveries() {
  const list = $("deliveriesList");
  if (!list) return;

  const { data, error } = await db.from("deliveries").select("*")
    .is("archived_at", null)
    .order("created_at", { ascending: false }).limit(200);

  if (error) throw error;
  list.innerHTML = (data || []).map(d => deliveryCard(d)).join("") ||
    "<p>No active deliveries found.</p>";
}

async function archiveDelivery(id) {
  if (!confirm("Archive this delivery? It will not be permanently deleted.")) return;

  const { error } = await db.from("deliveries").update({
    archived_at: new Date().toISOString(),
    archived_by: currentAdmin.id
  }).eq("id", id).is("archived_at", null);

  if (error) {
    alert(error.message);
    return;
  }

  await Promise.all([loadDeliveries(), loadArchivedDeliveries(), loadStats()]);
}

async function loadArchivedDeliveries() {
  const list = $("archivedDeliveriesList");
  if (!list) return;

  const { data, error } = await db.from("deliveries").select("*")
    .not("archived_at", "is", null)
    .order("archived_at", { ascending: false }).limit(200);

  if (error) throw error;
  list.innerHTML = (data || []).map(d => deliveryCard(d, true)).join("") ||
    "<p>No archived deliveries.</p>";
}

async function restoreDelivery(id) {
  if (!confirm("Restore this delivery?")) return;

  const { error } = await db.from("deliveries").update({
    archived_at: null,
    archived_by: null
  }).eq("id", id);

  if (error) {
    alert(error.message);
    return;
  }

  await Promise.all([loadArchivedDeliveries(), loadDeliveries(), loadStats()]);
}

/* PAYMENT REPORTS */

async function loadPaymentReport() {
  message("paymentReportMessage", "");

  const from = value("fromDate");
  const to = value("toDate");

  let query = db.from("delivery_payments").select("*")
    .order("collected_at", { ascending: false });

  if (from) query = query.gte("collected_at", from + "T00:00:00");
  if (to) query = query.lte("collected_at", to + "T23:59:59");

  const { data: payments, error } = await query;
  if (error) {
    message("paymentReportMessage", error.message, true);
    return;
  }

  const rows = payments || [];
  const totals = { cash: 0, card: 0, online: 0 };

  rows.forEach(p => {
    const method = String(p.payment_method || "").toLowerCase();
    if (Object.prototype.hasOwnProperty.call(totals, method)) {
      totals[method] += Number(p.amount || 0);
    }
  });

  if ($("cashTotal")) $("cashTotal").textContent = money(totals.cash);
  if ($("cardTotal")) $("cardTotal").textContent = money(totals.card);
  if ($("onlineTotal")) $("onlineTotal").textContent = money(totals.online);

  const total = totals.cash + totals.card + totals.online;
  if ($("totalCollected")) $("totalCollected").textContent = money(total);

  const { data: deliveries, error: deliveryError } = await db
    .from("deliveries").select("id,amount,collected_amount,is_test");

  if (deliveryError) {
    message("paymentReportMessage", deliveryError.message, true);
    return;
  }

  const pending = (deliveries || []).filter(d => !d.is_test).reduce((sum, d) =>
    sum + Math.max(0, Number(d.amount || 0) - Number(d.collected_amount || 0)), 0);

  if ($("pendingTotal")) $("pendingTotal").textContent = money(pending);

  const target = $("paymentHistoryList") || $("deliveriesList");
  if (target) {
    target.innerHTML = rows.map(p => `
      <article class="payment-row">
        <h3>${money(p.amount)}</h3>
        <p>Method: ${escapeHTML(p.payment_method || "-")}</p>
        <p>Collected: ${dateTime(p.collected_at)}</p>
        <p>Delivery ID: ${escapeHTML(p.delivery_id)}</p>
        <p>Driver ID: ${escapeHTML(p.driver_id)}</p>
      </article>`).join("") || "<p>No payments in this date range.</p>";
  }

  message("paymentReportMessage", `${rows.length} payment records loaded.`);
  window.kgPaymentRows = rows;
  window.kgPaymentTotals = totals;
}

/* EXPORTS */

function downloadCSV(filename, rows) {
  if (!rows?.length) {
    alert("No data to export.");
    return;
  }

  const headers = Object.keys(rows[0]);
  const csv = [
    headers.join(","),
    ...rows.map(row => headers.map(key =>
      `"${String(row[key] ?? "").replace(/"/g, '""')}"`
    ).join(","))
  ].join("\r\n");

  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadExcel(filename, rows, sheetName = "Report") {
  if (!rows?.length) {
    alert("No data to export.");
    return;
  }
  if (!window.XLSX) {
    alert("Excel library is not loaded. Use CSV export.");
    return;
  }

  const worksheet = XLSX.utils.json_to_sheet(rows);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, sheetName);
  XLSX.writeFile(workbook, filename);
}

function paymentExportRows() {
  return (window.kgPaymentRows || []).map(p => ({
    payment_id: p.id,
    delivery_id: p.delivery_id,
    driver_id: p.driver_id,
    amount: p.amount,
    payment_method: p.payment_method,
    collected_at: p.collected_at,
    duty_session_id: p.duty_session_id || ""
  }));
}

async function exportPaymentCSV() {
  if (!window.kgPaymentRows) await loadPaymentReport();
  downloadCSV("kg-burgers-payments.csv", paymentExportRows());
}

async function exportPaymentExcel() {
  if (!window.kgPaymentRows) await loadPaymentReport();
  downloadExcel("kg-burgers-payments.xlsx", paymentExportRows(), "Payments");
}


/* DAILY ACCOUNTS */


/* DAILY ACCOUNTS */

async function loadDailyAccounts() {
  const list = $("dailyAccountsList");
  if (!list) return;

  const selectedDate = value("accountsDate") || today();
  const search = value("accountsSearch").toLowerCase();

  const [driversResult, businessResult] = await Promise.all([
    db.from("kg_daily_driver_accounts")
      .select("*")
      .eq("duty_date", selectedDate)
      .order("driver_name"),

    db.from("kg_business_daily_accounts")
      .select("*")
      .eq("duty_date", selectedDate)
  ]);

  if (driversResult.error) throw driversResult.error;
  if (businessResult.error) throw businessResult.error;

  const drivers = driversResult.data || [];
  const business = businessResult.data || [];

  // Search by driver name while typing.
  const filtered = search
    ? drivers.filter(d =>
        String(d.driver_name || "").toLowerCase().includes(search)
      )
    : drivers;

  const fields = [
    "opening_cash",
    "cash_collections",
    "card_collections",
    "online_collections",
    "cash_expenses",
    "card_expenses",
    "online_expenses",
    "expected_handover",
    "actual_handover",
    "shortage_excess"
  ];

  const totals = {};

  fields.forEach(field => {
    totals[field] = filtered.reduce(
      (sum, d) => sum + Number(d[field] || 0),
      0
    );
  });

  // Show selected driver's total or business total.
  if ($("businessAccountsSummary")) {
    if (search) {
      const names = [
        ...new Set(filtered.map(d => d.driver_name).filter(Boolean))
      ];

      $("businessAccountsSummary").innerHTML = `
        <h2>${names.length === 1
          ? escapeHTML(names[0]) + " - Daily Total"
          : "Matching Drivers - Daily Total"}</h2>

        <div class="summary-grid">
          <p>Duty Sessions: <strong>${filtered.length}</strong></p>
          <p>Opening Cash: <strong>${money(totals.opening_cash)}</strong></p>
          <p>Cash Collections: <strong>${money(totals.cash_collections)}</strong></p>
          <p>Card Collections: <strong>${money(totals.card_collections)}</strong></p>
          <p>Online Collections: <strong>${money(totals.online_collections)}</strong></p>
          <p>Cash Expenses: <strong>${money(totals.cash_expenses)}</strong></p>
          <p>Card Expenses: <strong>${money(totals.card_expenses)}</strong></p>
          <p>Online Expenses: <strong>${money(totals.online_expenses)}</strong></p>
          <p>Expected Handover: <strong>${money(totals.expected_handover)}</strong></p>
          <p>Actual Handover: <strong>${money(totals.actual_handover)}</strong></p>
          <p>Shortage / Excess: <strong>${money(totals.shortage_excess)}</strong></p>
        </div>`;
    } else {
      const summary = business[0];

      $("businessAccountsSummary").innerHTML = summary ? `
        <h2>Business Daily Total</h2>
        <div class="summary-grid">
          <p>Driver Sessions: <strong>${summary.driver_sessions ?? 0}</strong></p>
          <p>Opening Cash: <strong>${money(summary.opening_cash)}</strong></p>
          <p>Cash Collections: <strong>${money(summary.cash_collections)}</strong></p>
          <p>Card Collections: <strong>${money(summary.card_collections)}</strong></p>
          <p>Online Collections: <strong>${money(summary.online_collections)}</strong></p>
          <p>Cash Expenses: <strong>${money(summary.cash_expenses)}</strong></p>
          <p>Card Expenses: <strong>${money(summary.card_expenses)}</strong></p>
          <p>Online Expenses: <strong>${money(summary.online_expenses)}</strong></p>
          <p>Expected Handover: <strong>${money(summary.expected_handover)}</strong></p>
          <p>Actual Handover: <strong>${money(summary.actual_handover)}</strong></p>
          <p>Shortage / Excess: <strong>${money(summary.shortage_excess)}</strong></p>
          <p>Pending Handovers: <strong>${summary.pending_handovers ?? 0}</strong></p>
          <p>Disputed Handovers: <strong>${summary.disputed_handovers ?? 0}</strong></p>
        </div>` : "<p>No business accounts for this date.</p>";
    }
  }

  // Display matching driver account cards.
  list.innerHTML = filtered.map(d => `
    <article class="account-card">
      <h3>${escapeHTML(d.driver_name || "Driver")}</h3>
      <p>Duty: ${dateTime(d.started_at)} – ${dateTime(d.ended_at)}</p>
      <p>Status: ${escapeHTML(d.status || "-")}</p>
      <p>Opening Cash: ${money(d.opening_cash)}</p>
      <p>Cash Collections: ${money(d.cash_collections)}</p>
      <p>Card Collections: ${money(d.card_collections)}</p>
      <p>Online Collections: ${money(d.online_collections)}</p>
      <p>Cash Expenses: ${money(d.cash_expenses)}</p>
      <p>Card Expenses: ${money(d.card_expenses)}</p>
      <p>Online Expenses: ${money(d.online_expenses)}</p>
      <p>Expected Handover: ${money(d.expected_handover)}</p>
      <p>Actual Handover: ${money(d.actual_handover)}</p>
      <p>Shortage / Excess: ${money(d.shortage_excess)}</p>
      <p>Handover: ${escapeHTML(d.handover_status || "pending")}</p>
    </article>
  `).join("") || "<p>No driver accounts found for this search and date.</p>";

  // Save current filtered data for Excel export.
  window.kgDailyDriverAccounts = filtered;
  window.kgDailyBusinessAccounts = search ? [] : business;
}

async function exportAccountsExcel() {
  await loadDailyAccounts();

  const drivers = window.kgDailyDriverAccounts || [];
  const business = window.kgDailyBusinessAccounts || [];

  if (!drivers.length && !business.length) {
    alert("No daily account data to export.");
    return;
  }

  if (!window.XLSX) {
    alert("Excel library is not loaded.");
    return;
  }

  const workbook = XLSX.utils.book_new();

  if (drivers.length) {
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(drivers),
      "Driver Accounts"
    );
  }

  if (business.length) {
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(business),
      "Business Accounts"
    );
  }

  const search = value("accountsSearch");
  const filename = search
    ? `kg-burgers-driver-accounts-${value("accountsDate") || today()}.xlsx`
    : `kg-burgers-accounts-${value("accountsDate") || today()}.xlsx`;

  XLSX.writeFile(workbook, filename);
}


/* CASH HANDOVERS */

async function loadHandoverList() {
  const list = $("handoverList");
  if (!list) return;

  const { data, error } = await db.from("duty_sessions")
    .select("id,driver_id,started_at,ended_at,opening_cash,expected_handover,actual_handover,shortage_excess,handover_status")
    .not("ended_at", "is", null)
    .order("ended_at", { ascending: false }).limit(200);

  if (error) throw error;

  const names = await getDriverNames((data || []).map(d => d.driver_id));
  const pending = (data || []).filter(d =>
    !["approved", "rejected"].includes(String(d.handover_status || "").toLowerCase())
  );

  list.innerHTML = pending.map(d => `
    <article class="handover-card">
      <h3>${escapeHTML(names[d.driver_id] || "Driver")}</h3>
      <p>Ended: ${dateTime(d.ended_at)}</p>
      <p>Opening Cash: ${money(d.opening_cash)}</p>
      <p>Expected: ${money(d.expected_handover)}</p>
      <p>Actual: ${money(d.actual_handover)}</p>
      <p>Difference: ${money(d.shortage_excess)}</p>
      <p>Status: ${escapeHTML(d.handover_status || "pending")}</p>
      <div class="button-row">
        <button class="btn primary" onclick="verifyHandover('${d.id}',true)">Approve</button>
        <button class="btn danger" onclick="verifyHandover('${d.id}',false)">Reject</button>
      </div>
    </article>`).join("") || "<p>No pending handovers.</p>";
}

async function verifyHandover(sessionId, approved) {
  const action = approved ? "approve" : "reject";
  if (!confirm(`Are you sure you want to ${action} this handover?`)) return;

  const { error } = await db.rpc("kg_verify_duty_handover", {
    p_duty_session_id: sessionId,
    p_approved: approved
  });

  if (error) {
    alert(error.message);
    return;
  }

  await Promise.all([loadHandoverList(), loadDailyAccounts()]);
  alert(`Handover ${action}d successfully.`);
}

/* DRIVER EXPENSES */

async function loadExpenses() {
  message("expensesMessage", "");
  const list = $("expensesList");
  if (!list) return;

  const from = value("expenseFrom");
  const to = value("expenseTo");

  let query = db.from("driver_expenses").select("*")
    .order("created_at", { ascending: false }).limit(1000);

  if (from) query = query.gte("created_at", from + "T00:00:00");
  if (to) query = query.lte("created_at", to + "T23:59:59");

  const { data, error } = await query;
  if (error) {
    message("expensesMessage", error.message, true);
    return;
  }

  const rows = data || [];
  let names = {};

  try {
    names = await getDriverNames(rows.map(e => e.driver_id));
  } catch (e) {
    message("expensesMessage", e.message, true);
    return;
  }

  list.innerHTML = rows.map(e => `
    <article class="expense-card">
      <h3>${escapeHTML(names[e.driver_id] || "Driver")}</h3>
      <p>Category: ${escapeHTML(e.category || "-")}</p>
      <p>Description: ${escapeHTML(e.description || "-")}</p>
      <p>Amount: ${money(e.amount)}</p>
      <p>Method: ${escapeHTML(e.payment_method || "-")}</p>
      <p>Date: ${dateTime(e.created_at)}</p>
      ${e.receipt_path
        ? `<button class="btn secondary" onclick="viewExpenseReceipt('${escapeHTML(e.receipt_path)}')">View Receipt</button>`
        : ""}
    </article>`).join("") || "<p>No expenses found.</p>";

  window.kgExpenseRows = rows.map(e => ({
    driver: names[e.driver_id] || "",
    category: e.category,
    description: e.description,
    amount: e.amount,
    payment_method: e.payment_method,
    created_at: e.created_at,
    duty_session_id: e.duty_session_id
  }));

  message("expensesMessage", `${rows.length} expense records loaded.`);
}

async function viewExpenseReceipt(path) {
  try {
    const { data, error } = await db.storage
      .from("driver-expense-receipts").createSignedUrl(path, 300);

    if (error) throw error;
    window.open(data.signedUrl, "_blank", "noopener");
  } catch (e) {
    alert(e.message || "Could not open receipt.");
  }
}

async function exportExpensesExcel() {
  await loadExpenses();
  downloadExcel("kg-burgers-driver-expenses.xlsx", window.kgExpenseRows || [], "Expenses");
}

/* LIVE GPS */

function driverMarkerIcon() {
  return {
    url: "https://maps.google.com/mapfiles/ms/icons/yellow-dot.png",
    scaledSize: new google.maps.Size(42, 42),
    anchor: new google.maps.Point(21, 42)
  };
}

async function loadLiveGPS() {
  const list = $("gpsList");
  if (!map || !window.google?.maps) return;

  const { data, error } = await db.from("gps_locations")
    .select("id,driver_id,latitude,longitude,accuracy_m,speed_kmh,heading,recorded_at")
    .order("recorded_at", { ascending: false }).limit(500);

  if (error) {
    if (list) list.textContent = error.message;
    return;
  }

  const latest = new Map();
  (data || []).forEach(row => {
    if (!latest.has(row.driver_id)) latest.set(row.driver_id, row);
  });

  const driverIds = [...latest.keys()];
  const names = await getDriverNames(driverIds);
  const currentIds = new Set(driverIds);

  Object.keys(liveMarkers).forEach(id => {
    if (!currentIds.has(id)) {
      liveMarkers[id].setMap(null);
      delete liveMarkers[id];
    }
  });

  const rows = [];

  latest.forEach((gps, driverId) => {
    const lat = Number(gps.latitude);
    const lng = Number(gps.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

    const position = { lat, lng };
    const name = names[driverId] || "Driver";

    if (!liveMarkers[driverId]) {
      liveMarkers[driverId] = new google.maps.Marker({
        position, map, title: name, icon: driverMarkerIcon(gps.heading)
      });
    } else {
      liveMarkers[driverId].setPosition(position);
      liveMarkers[driverId].setTitle(name);
      liveMarkers[driverId].setIcon(driverMarkerIcon(gps.heading));
    }

    const info = new google.maps.InfoWindow({
      content: `<strong>${escapeHTML(name)}</strong>
        <p>Speed: ${Number(gps.speed_kmh || 0).toFixed(1)} km/h</p>
        <p>Updated: ${escapeHTML(dateTime(gps.recorded_at))}</p>`
    });

    google.maps.event.clearListeners(liveMarkers[driverId], "click");
    liveMarkers[driverId].addListener("click", () => info.open(map, liveMarkers[driverId]));

    rows.push({ name, lat, lng, speed: gps.speed_kmh, updated: gps.recorded_at });
  });

  if (list) {
    list.innerHTML = rows.map(r => `
      <article class="gps-row">
        <strong>${escapeHTML(r.name)}</strong>
        <p>Location: ${r.lat.toFixed(6)}, ${r.lng.toFixed(6)}</p>
        <p>Speed: ${Number(r.speed || 0).toFixed(1)} km/h</p>
        <p>Updated: ${dateTime(r.updated)}</p>
        <button class="btn secondary" onclick="focusDriverGPS(${r.lat},${r.lng})">View on Map</button>
      </article>`).join("") || "<p>No GPS locations available.</p>";
  }
}

function focusDriverGPS(lat, lng) {
  if (!map) return;
  map.setCenter({ lat, lng });
  map.setZoom(17);
}

/* GPS HISTORY */

async function loadGPSHistory() {
  message("historyMessage", "");

  const driverId = value("historyDriver");
  const from = value("historyFrom");
  const to = value("historyTo");

  if (!driverId) {
    message("historyMessage", "Select a driver first.", true);
    return;
  }

  let query = db.from("gps_locations")
    .select("latitude,longitude,accuracy_m,speed_kmh,heading,recorded_at")
    .eq("driver_id", driverId)
    .order("recorded_at", { ascending: true })
    .limit(5000);

  if (from) query = query.gte("recorded_at", from + "T00:00:00");
  if (to) query = query.lte("recorded_at", to + "T23:59:59");

  const { data, error } = await query;

  if (error) {
    message("historyMessage", error.message, true);
    return;
  }

  const rows = data || [];
  const list = $("historyList");

  if (gpsHistoryMarker) {
    gpsHistoryMarker.setMap(null);
    gpsHistoryMarker = null;
  }

  if (list) {
    list.innerHTML = rows.map(r => {
      const lat = Number(r.latitude);
      const lng = Number(r.longitude);

      return `
        <article class="gps-history-row"
          style="cursor:pointer"
          onclick="focusHistoryGPS(${lat},${lng})">

          <p><strong>${dateTime(r.recorded_at)}</strong></p>

          <p>${lat.toFixed(6)}, ${lng.toFixed(6)}</p>

          <p>Speed: ${Number(r.speed_kmh || 0).toFixed(1)} km/h</p>

          <p style="color:#d4af37">
            Click to view this location on map
          </p>

        </article>`;
    }).join("") || "<p>No GPS history found.</p>";
  }

  if (rows.length && window.google?.maps && $("historyMap")) {
    if (!gpsHistoryMap) initGoogleMaps();

    google.maps.event.trigger(gpsHistoryMap, "resize");
  }

  message("historyMessage", `${rows.length} GPS records loaded.`);
}

function focusHistoryGPS(lat, lng) {
  lat = Number(lat);
  lng = Number(lng);

  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 || lat > 90 ||
    lng < -180 || lng > 180
  ) {
    return;
  }

  if (!window.google?.maps || !gpsHistoryMap) {
    alert("History map is not ready. Please try again.");
    return;
  }

  const position = { lat, lng };

  if (gpsHistoryMarker) {
    gpsHistoryMarker.setMap(null);
  }

  gpsHistoryMap.setCenter(position);
  gpsHistoryMap.setZoom(17);

  gpsHistoryMarker = new google.maps.Marker({
    position,
    map: gpsHistoryMap,
    title: "KG BURGERS Driver GPS Location",
    icon: driverMarkerIcon(0),
    animation: google.maps.Animation.DROP
  });
}

async function populateHistoryDrivers() {
  const select = $("historyDriver");
  if (!select) return;

  const previous = select.value;
  const { data: drivers, error } = await db.from("drivers")
    .select("id,profile_id,is_active").eq("is_active", true);

  if (error) throw error;

  const profileIds = [...new Set((drivers || []).map(d => d.profile_id).filter(Boolean))];
  const { data: profiles, error: profileError } = profileIds.length
    ? await db.from("profiles").select("id,full_name,is_active").in("id", profileIds)
    : { data: [], error: null };

  if (profileError) throw profileError;

  const profileMap = Object.fromEntries((profiles || []).map(p => [p.id, p]));

  select.innerHTML = '<option value="">Select Driver</option>' +
    (drivers || []).filter(d => profileMap[d.profile_id]?.is_active).map(d =>
      `<option value="${d.id}">${escapeHTML(profileMap[d.profile_id]?.full_name || "Driver")}</option>`
    ).join("");

  if ((drivers || []).some(d => d.id === previous)) select.value = previous;
}

/* EVENT LISTENERS */

function bind(id, event, handler) {
  const el = $(id);
  if (el) el.addEventListener(event, handler);
}

function setupEvents() {
  // Prevent browser reload on form submissions.
  bind("loginForm", "submit", e => {
    e.preventDefault();
    loginAdmin();
  });

  bind("applyLocationLinkBtn", "click", applyCustomerLocationLink);

  bind("driverForm", "submit", e => {
    e.preventDefault();
    addDriver();
  });

  bind("deliveryForm", "submit", e => {
    e.preventDefault();
    createDelivery();
  });

  bind("logoutBtn", "click", logoutAdmin);
  bind("refreshBtn", "click", refreshDashboard);

  bind("reportBtn", "click", () => loadPaymentReport().catch(e =>
    message("paymentReportMessage", e.message, true)));

  bind("csvBtn", "click", exportPaymentCSV);
  bind("excelBtn", "click", exportPaymentExcel);
  bind("accountsSearchBtn", "click", loadDailyAccounts);
  bind("accountsExcelBtn", "click", exportAccountsExcel);
  bind("expensesSearchBtn", "click", loadExpenses);
  bind("expensesExcelBtn", "click", exportExpensesExcel);
  bind("gpsRefreshBtn", "click", loadLiveGPS);
  bind("historySearchBtn", "click", loadGPSHistory);

  bind("accountsSearch", "input", () => loadDailyAccounts().catch(console.error));

  document.querySelectorAll(".nav-link").forEach(button => {
    button.addEventListener("click", () => showSection(button.dataset.section));
  });

  document.querySelectorAll("[data-go]").forEach(button => {
    button.addEventListener("click", () => showSection(button.dataset.go));
  });
}

/* STARTUP */

document.addEventListener("DOMContentLoaded", async () => {
  setupEvents();
  setTodayDefaults();

  if (window.google?.maps) initGoogleMaps();

  await restoreAdminSession();

  db.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT" || !session) {
      stopAutoRefresh();
      currentAdmin = null;
      showLogin();
    }
  });
});

/* INLINE HTML BUTTON HANDLERS */

window.changeDriverStatus = changeDriverStatus;
window.archiveDelivery = archiveDelivery;
window.restoreDelivery = restoreDelivery;
window.verifyHandover = verifyHandover;
window.viewExpenseReceipt = viewExpenseReceipt;
window.focusDriverGPS = focusDriverGPS;
window.focusHistoryGPS = focusHistoryGPS;


/* =========================================================
   KG BURGERS - GOOGLE MAPS SHORT LINK SUPPORT
   Add this entire block at the VERY END of app.js
   ========================================================= */

async function applyCustomerLocationLink() {
  const link = value("customerLocationLink");

  if (!link) {
    message(
      "locationLinkMessage",
      "Please paste the customer's Google Maps link.",
      true
    );
    return;
  }

  const button = $("applyLocationLinkBtn");

  if (button) {
    button.disabled = true;
    button.textContent = "Finding location...";
  }

  try {
    // First check whether coordinates are already in the link.
    let coordinates = extractCoordinatesFromText(link);

    // If coordinates are not available, resolve the short link
    // through the Supabase Edge Function.
    if (!coordinates) {
      const { data, error } = await db.functions.invoke(
        "resolve-map-link",
        {
          body: { url: link }
        }
      );

      if (error) {
        throw new Error(
          error.message || "Could not resolve Google Maps link."
        );
      }

      if (data?.error) {
        throw new Error(data.error);
      }

      if (
        !data?.success ||
        !Number.isFinite(Number(data.lat)) ||
        !Number.isFinite(Number(data.lng))
      ) {
        throw new Error(
          "Coordinates not found. Please check the Google Maps link."
        );
      }

      coordinates = {
        lat: Number(data.lat),
        lng: Number(data.lng)
      };
    }

    // Validate coordinates.
    if (
      coordinates.lat < -90 ||
      coordinates.lat > 90 ||
      coordinates.lng < -180 ||
      coordinates.lng > 180
    ) {
      throw new Error("Invalid customer location coordinates.");
    }

    // Set customer location and marker.
    setCustomerLocation(
      coordinates.lat,
      coordinates.lng,
      17
    );

    message(
      "locationLinkMessage",
      "Customer location selected successfully."
    );

  } catch (error) {
    console.error("Customer Google Maps location:", error);

    message(
      "locationLinkMessage",
      error.message || "Could not find customer location.",
      true
    );

  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "Use Location";
    }
  }
}

// Rebind the button to the updated function.
document.addEventListener("DOMContentLoaded", () => {
  const button = $("applyLocationLinkBtn");

  if (button) {
    button.addEventListener("click", applyCustomerLocationLink);
  }

  const input = $("customerLocationLink");

  if (input) {
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") {
        event.preventDefault();
        applyCustomerLocationLink();
      }
    });
  }
});

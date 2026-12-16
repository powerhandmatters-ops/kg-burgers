
/* =====================================================
   KG BURGERS ADMIN DASHBOARD
   Existing Supabase schema preserved.
   ===================================================== */

(() => {
  "use strict";

  const cfg = window.KG_CONFIG || {};

  const $ = id => document.getElementById(id);

 const requiredIds = [
  "loginCard", "dashboard", "email", "password",
  "loginBtn", "message", "logoutBtn", "refreshBtn",
  "driverCount", "activeCount", "deliveryCount",
  "driversList", "deliveriesList"
];
  const missing = requiredIds.filter(id => !$(id));

  if (missing.length) {
    console.error("KG BURGERS: Missing HTML elements:", missing);
    return;
  }

  if (
    !window.supabase ||
    !cfg.supabaseUrl ||
    !cfg.supabasePublishableKey
  ) {
    $("message").textContent =
      "Supabase configuration is missing. Check config.js.";
    return;
  }

  const sb = window.supabase.createClient(
    cfg.supabaseUrl,
    cfg.supabasePublishableKey
  );

  let currentUser = null;
  let allDeliveries = [];
  let isLoading = false;

  /* HELPERS */

  const say = (id, message, error = false) => {
    const element = $(id);
    if (!element) return;

    element.textContent = message || "";
    element.style.color = error ? "#ff7777" : "#eab82f";
  };

  const esc = value =>
    String(value ?? "").replace(/[&<>"']/g, char => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[char]);

  const setButtonLoading = (id, loading, text) => {
    const button = $(id);
    if (!button) return;

    button.disabled = loading;

    if (loading) {
      button.dataset.originalText = button.textContent;
      button.textContent = text || "PLEASE WAIT...";
    } else if (button.dataset.originalText) {
      button.textContent = button.dataset.originalText;
      delete button.dataset.originalText;
    }
  };

  function statusLabel(status) {
    const value = String(status || "pending")
      .replace(/_/g, " ");

    return esc(value.toUpperCase());
  }

 /* PASSWORD VISIBILITY */

if ($("togglePassword")) {
  $("togglePassword").addEventListener("click", () => {
    const password = $("password");
    const visible = password.type === "password";

    password.type = visible ? "text" : "password";
    $("togglePassword").textContent = visible ? "HIDE" : "SHOW";
  });
}
  /* LOGIN */

  async function login(event) {
    event.preventDefault();

    const email = $("email").value.trim();
    const password = $("password").value;

    if (!email || !password) {
      say("message", "Enter your email and password.", true);
      return;
    }

    setButtonLoading("loginBtn", true, "VERIFYING ACCESS...");
    say("message", "Connecting to secure admin portal...");

    try {
      const { error } = await sb.auth.signInWithPassword({
        email,
        password
      });

      if (error) throw error;

      await showDashboard();

    } catch (error) {
      console.error("Login error:", error);
      say("message", error.message || "Login failed.", true);

      await sb.auth.signOut();

    } finally {
      setButtonLoading("loginBtn", false);
    }
  }

  const loginForm = $("loginForm");

if (loginForm) {
  loginForm.addEventListener("submit", login);
} else {
  $("loginBtn").addEventListener("click", login);
}

  /* ADMIN VERIFICATION */

  async function showDashboard() {
    try {
      const {
        data: { user },
        error
      } = await sb.auth.getUser();

      if (error || !user) {
        throw error || new Error("Session expired. Please sign in.");
      }

      const { data: profile, error: profileError } =
        await sb.from("profiles")
          .select("role,is_active")
          .eq("id", user.id)
          .single();

      if (profileError) throw profileError;

      if (
        profile.role !== "admin" ||
        profile.is_active !== true
      ) {
        await sb.auth.signOut();
        throw new Error("This account is not an active administrator.");
      }

      currentUser = user;

      $("loginCard").classList.add("hidden");
      $("dashboard").classList.remove("hidden");

      say("message", "");

      await refresh();

    } catch (error) {
      console.error("Admin verification:", error);

      $("dashboard").classList.add("hidden");
      $("loginCard").classList.remove("hidden");

      say("message", error.message || "Unable to access dashboard.", true);
    }
  }

  /* DASHBOARD REFRESH */

  async function refresh() {
    if (isLoading) return;

    isLoading = true;
    setButtonLoading("refreshBtn", true, "REFRESHING...");

    try {
      await Promise.all([
        loadDrivers(),
        loadDeliveries(),
        loadActiveDuties()
      ]);

    } catch (error) {
      console.error("Refresh error:", error);

    } finally {
      isLoading = false;
      setButtonLoading("refreshBtn", false);
    }
  }

  $("refreshBtn").addEventListener("click", refresh);

  /* LOAD DRIVERS */

  async function loadDrivers() {
    const { data, error } = await sb
      .from("drivers")
      .select(`
        id,
        profile_id,
        vehicle_id,
        is_active,
        profiles(full_name,phone,is_active),
        vehicles(registration_no)
      `)
      .order("created_at", { ascending: false });

    if (error) {
      $("driversList").textContent =
        "Could not load drivers: " + error.message;
      throw error;
    }

    const drivers = data || [];

    $("driverCount").textContent = drivers.length;

    const activeDrivers = drivers.filter(driver =>
      driver.is_active !== false &&
      driver.profiles?.is_active !== false
    );

    $("driverSelect").innerHTML =
      '<option value="">Choose driver</option>' +
      activeDrivers.map(driver => `
        <option value="${esc(driver.id)}">
          ${esc(driver.profiles?.full_name || "Driver")}
        </option>
      `).join("");

    if (!drivers.length) {
      $("driversList").textContent = "No drivers added yet.";
      return;
    }

    $("driversList").innerHTML = `
      <table>
        <thead>
          <tr>
            <th>DRIVER NAME</th>
            <th>PHONE</th>
            <th>VEHICLE</th>
            <th>STATUS</th>
          </tr>
        </thead>
        <tbody>
          ${drivers.map(driver => {
            const active =
              driver.is_active !== false &&
              driver.profiles?.is_active !== false;

            return `
              <tr>
                <td>${esc(driver.profiles?.full_name || "Driver")}</td>
                <td>${esc(driver.profiles?.phone || "—")}</td>
                <td>${esc(driver.vehicles?.registration_no || "Not assigned")}</td>
                <td>
                  <span class="${active ? "status-active" : "status-inactive"}">
                    ${active ? "ACTIVE" : "INACTIVE"}
                  </span>
                </td>
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    `;
  }

  /* LOAD ACTIVE DUTIES */

  async function loadActiveDuties() {
    const { data, error } = await sb
      .from("duty_sessions")
      .select("id")
      .eq("status", "active");

    if (error) {
      $("activeCount").textContent = "—";
      console.error("Duty session error:", error);
      return;
    }

    $("activeCount").textContent = (data || []).length;
  }

  /* LOAD DELIVERIES */

  async function loadDeliveries() {
    const { data, error } = await sb
      .from("deliveries")
      .select(`
        id,
        customer_name,
        customer_phone,
        delivery_address,
        status,
        driver_id,
        created_at,
        drivers(profiles(full_name))
      `)
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      $("deliveriesList").textContent =
        "Could not load deliveries: " + error.message;
      throw error;
    }

    allDeliveries = data || [];

    $("deliveryCount").textContent =
      allDeliveries.filter(delivery =>
        !["delivered", "cancelled"].includes(
          String(delivery.status).toLowerCase()
        )
      ).length;

    renderDeliveries();
  }

 /* DELIVERY SEARCH */

function renderDeliveries() {
  const searchBox = $("deliverySearch");
  const query = searchBox ? searchBox.value.trim().toLowerCase() : "";

  const filtered = allDeliveries.filter(delivery => {
    const searchable = [
      delivery.customer_name,
      delivery.customer_phone,
      delivery.delivery_address,
      delivery.status,
      delivery.drivers?.profiles?.full_name
    ].join(" ").toLowerCase();

    return searchable.includes(query);
  });

  if (!filtered.length) {
    $("deliveriesList").textContent =
      query ? "No matching deliveries found." : "No deliveries yet.";
    return;
  }

  $("deliveriesList").innerHTML = `
    <table>
      <thead>
        <tr>
          <th>CUSTOMER</th>
          <th>PHONE</th>
          <th>ADDRESS</th>
          <th>DRIVER</th>
          <th>STATUS</th>
        </tr>
      </thead>
      <tbody>
        ${filtered.map(delivery => `
          <tr>
            <td>${esc(delivery.customer_name)}</td>
            <td>${esc(delivery.customer_phone || "—")}</td>
            <td>${esc(delivery.delivery_address)}</td>
            <td>${esc(delivery.drivers?.profiles?.full_name || "Unassigned")}</td>
            <td>${statusLabel(delivery.status)}</td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  `;
}

if ($("deliverySearch")) {
  $("deliverySearch").addEventListener("input", renderDeliveries);
}

  /* ADD DRIVER */

  $("addDriverBtn").addEventListener("click", async () => {
    const full_name = $("driverName").value.trim();
    const phone = $("driverPhone").value.trim();
    const email = $("driverEmail").value.trim();
    const password = $("driverPassword").value;
    const preferred_language = $("driverLanguage").value;

    if (!full_name || !email || password.length < 8) {
      say(
        "driverMessage",
        "Enter name, email and a password with at least 8 characters.",
        true
      );
      return;
    }

    setButtonLoading("addDriverBtn", true, "CREATING ACCOUNT...");
    say("driverMessage", "Creating driver account...");

    try {
      const { data, error } = await sb.functions.invoke(
        "create-driver",
        {
          body: {
            full_name,
            phone,
            email,
            password,
            preferred_language
          }
        }
      );

      if (error) throw error;
      if (data?.error) throw new Error(data.error);

      say("driverMessage", "Driver account created successfully.");

      [
        "driverName",
        "driverPhone",
        "driverEmail",
        "driverPassword"
      ].forEach(id => $(id).value = "");

      await refresh();

    } catch (error) {
      console.error("Create driver error:", error);

      say(
        "driverMessage",
        "Could not add driver: " + (error.message || String(error)),
        true
      );

    } finally {
      setButtonLoading("addDriverBtn", false);
    }
  });

  /* CREATE DELIVERY */

  $("createDelivery").addEventListener("click", async () => {
    if (!currentUser) {
      say("deliveryMessage", "Please sign in again.", true);
      return;
    }

    const driverId = $("driverSelect").value;

    const payload = {
      customer_name: $("customerName").value.trim(),
      customer_phone: $("customerPhone").value.trim() || null,
      delivery_address: $("deliveryAddress").value.trim(),
      driver_id: driverId || null,
      created_by: currentUser.id,
      assigned_at: driverId ? new Date().toISOString() : null
    };

    if (!payload.customer_name || !payload.delivery_address) {
      say(
        "deliveryMessage",
        "Customer name and delivery address are required.",
        true
      );
      return;
    }

    setButtonLoading("createDelivery", true, "CREATING DELIVERY...");
    say("deliveryMessage", "Saving delivery...");

    try {
      const { error } = await sb
        .from("deliveries")
        .insert(payload);

      if (error) throw error;

      say("deliveryMessage", "Delivery created successfully.");

      [
        "customerName",
        "customerPhone",
        "deliveryAddress"
      ].forEach(id => $(id).value = "");

      $("driverSelect").value = "";

      await refresh();

    } catch (error) {
      console.error("Create delivery error:", error);

      say(
        "deliveryMessage",
        "Could not create delivery: " + error.message,
        true
      );

    } finally {
      setButtonLoading("createDelivery", false);
    }
  });

  /* LOGOUT */

  $("logoutBtn").addEventListener("click", async () => {
    const button = $("logoutBtn");
    button.disabled = true;

    const { error } = await sb.auth.signOut();

    if (error) {
      button.disabled = false;
      alert("Sign out failed: " + error.message);
      return;
    }

    location.reload();
  });

  /* MOBILE / DESKTOP NAVIGATION */

  document.querySelectorAll(".nav-link").forEach(link => {
    link.addEventListener("click", () => {
      document.querySelectorAll(".nav-link")
        .forEach(item => item.classList.remove("active"));

      link.classList.add("active");
    });
  });

  /* EXISTING SESSION */

  sb.auth.getSession().then(({ data, error }) => {
    if (error) {
      console.error("Session error:", error);
      return;
    }

    if (data?.session) {
      showDashboard();
    }
  });

})();

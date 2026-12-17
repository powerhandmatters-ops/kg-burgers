
/* =====================================================
   KG BURGERS ADMIN DASHBOARD
   Supabase + Driver Management + Deliveries + GPS
   + PAYMENT COLLECTION + EXCEL REPORTS
   ===================================================== */

(() => {
  "use strict";

  const cfg = window.KG_CONFIG || {};
  const $ = id => document.getElementById(id);

  const requiredIds = [
    "loginCard", "dashboard", "email", "password",
    "loginBtn", "message", "logoutBtn", "refreshBtn",
    "driverCount", "activeCount", "deliveryCount",
    "todayCount", "driversList", "deliveriesList",
    "driverSelect", "map", "gpsList"
  ];

  const missing = requiredIds.filter(id => !$(id));

  if (missing.length) {
    console.error("Missing HTML elements:", missing);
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
  let allDrivers = [];
  let allPayments = [];
  let isLoading = false;
  let map = null;
  let gpsMarkers = [];
  let refreshTimer = null;

  /* ================= HELPERS ================= */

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

  const formatDate = value => {
    if (!value) return "—";

    const date = new Date(value);

    if (Number.isNaN(date.getTime())) return "—";

    return date.toLocaleString();
  };

  const money = value =>
    "LKR " + Number(value || 0).toLocaleString("en-LK", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });

  const numberValue = value => {
    const number = Number(value || 0);
    return Number.isFinite(number) ? number : 0;
  };

  const outstanding = delivery =>
    Math.max(
      0,
      numberValue(delivery.amount) -
      numberValue(delivery.collected_amount)
    );

  const statusLabel = status =>
    esc(String(status || "pending").replace(/_/g, " ").toUpperCase());

  function isDriverActive(driver) {
    return driver.is_active === true &&
      driver.profiles?.is_active === true;
  }

  function csvEscape(value) {
    return '"' + String(value ?? "").replace(/"/g, '""') + '"';
  }

  /* ================= LOGIN ================= */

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

  $("loginBtn").addEventListener("click", login);

  /* ================= ADMIN VERIFICATION ================= */

  async function showDashboard() {
    try {
      const {
        data: { user },
        error
      } = await sb.auth.getUser();

      if (error || !user) {
        throw error || new Error("Session expired.");
      }

      const { data: profile, error: profileError } = await sb
        .from("profiles")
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

      initializeMap();

      await refresh();

      if (refreshTimer) clearInterval(refreshTimer);

      refreshTimer = setInterval(async () => {
        if (currentUser && !isLoading) {
          try {
            await Promise.all([
              loadActiveDuties(),
              loadGPS()
            ]);
          } catch (error) {
            console.error("Automatic refresh error:", error);
          }
        }
      }, 30000);

    } catch (error) {
      console.error("Admin verification:", error);

      $("dashboard").classList.add("hidden");
      $("loginCard").classList.remove("hidden");

      say("message", error.message || "Unable to access dashboard.", true);
    }
  }

  /* ================= REFRESH ================= */

  async function refresh() {
    if (isLoading || !currentUser) return;

    isLoading = true;
    setButtonLoading("refreshBtn", true, "REFRESHING...");

    try {
      await Promise.all([
        loadDrivers(),
        loadDeliveries(),
        loadPayments(),
        loadActiveDuties(),
        loadGPS()
      ]);

    } catch (error) {
      console.error("Refresh error:", error);

    } finally {
      isLoading = false;
      setButtonLoading("refreshBtn", false);
    }
  }

  $("refreshBtn").addEventListener("click", refresh);

  /* ================= LOAD DRIVERS ================= */

  async function loadDrivers() {
    const { data, error } = await sb
      .from("drivers")
      .select(`
        id,
        profile_id,
        vehicle_id,
        is_active,
        created_at,
        profiles(full_name,phone,is_active,preferred_language),
        vehicles(registration_no,vehicle_type)
      `)
      .order("created_at", { ascending: false });

    if (error) {
      $("driversList").textContent =
        "Could not load drivers: " + error.message;
      throw error;
    }

    allDrivers = data || [];

    const historyDriver = $("historyDriver");

    if (historyDriver) {
      const selectedDriver = historyDriver.value;

      historyDriver.innerHTML =
        '<option value="">All Drivers</option>' +
        allDrivers.map(driver => `
          <option value="${esc(driver.id)}">
            ${esc(driver.profiles?.full_name || "Driver")}
            - ${esc(driver.vehicles?.registration_no || "No vehicle")}
          </option>
        `).join("");

      historyDriver.value = selectedDriver;
    }

    $("driverCount").textContent = allDrivers.length;

    const activeDrivers = allDrivers.filter(isDriverActive);

    $("driverSelect").innerHTML =
      '<option value="">Unassigned</option>' +
      activeDrivers.map(driver => `
        <option value="${esc(driver.id)}">
          ${esc(driver.profiles?.full_name || "Driver")}
          - ${esc(driver.vehicles?.registration_no || "No vehicle")}
        </option>
      `).join("");

    if (!allDrivers.length) {
      $("driversList").textContent = "No drivers added yet.";
      return;
    }

    $("driversList").innerHTML = `
      <table>
        <thead>
          <tr>
            <th>DRIVER</th>
            <th>PHONE</th>
            <th>VEHICLE NUMBER</th>
            <th>VEHICLE TYPE</th>
            <th>STATUS</th>
            <th>ACTION</th>
          </tr>
        </thead>
        <tbody>
          ${allDrivers.map(driver => {
            const active = isDriverActive(driver);

            return `
              <tr>
                <td>${esc(driver.profiles?.full_name || "Driver")}</td>
                <td>${esc(driver.profiles?.phone || "—")}</td>
                <td>${esc(driver.vehicles?.registration_no || "—")}</td>
                <td>${esc(driver.vehicles?.vehicle_type || "—")}</td>
                <td>
                  <span class="${active ? "status-active" : "status-inactive"}">
                    ${active ? "ACTIVE" : "INACTIVE"}
                  </span>
                </td>
                <td>
                  <div class="action-buttons">
                    <button
                      class="${active ? "danger" : "success"}"
                      data-driver-action="${active ? "deactivate" : "activate"}"
                      data-driver-id="${esc(driver.id)}"
                    >
                      ${active ? "DEACTIVATE" : "ACTIVATE"}
                    </button>
                  </div>
                </td>
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    `;
  }

  /* ================= ACTIVATE / DEACTIVATE ================= */

  $("driversList").addEventListener("click", async event => {
    const button = event.target.closest("[data-driver-action]");

    if (!button) return;

    const driverId = button.dataset.driverId;
    const action = button.dataset.driverAction;
    const isActive = action === "activate";

    const driver = allDrivers.find(item => item.id === driverId);

    if (!driver) return;

    const name = driver.profiles?.full_name || "this driver";

    const confirmed = confirm(
      isActive
        ? `Activate ${name}?`
        : `Deactivate ${name}?`
    );

    if (!confirmed) return;

    button.disabled = true;
    button.textContent = "PLEASE WAIT...";

    try {
      const { data, error } = await sb.functions.invoke(
        "set-driver-status",
        {
          body: {
            driver_id: driverId,
            is_active: isActive
          }
        }
      );

      if (error) {
        let message = error.message;

        if (error.context?.json) {
          const response = await error.context.json().catch(() => null);
          message = response?.message || response?.error || message;
        }

        throw new Error(message);
      }

      if (data?.success !== true) {
        throw new Error(data?.message || "Status update failed.");
      }

      alert(data.message || "Driver status updated.");

      await refresh();

    } catch (error) {
      console.error("Driver status error:", error);
      alert("Could not update driver: " + error.message);
      await loadDrivers();
    }
  });

  /* ================= ACTIVE DUTIES ================= */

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

  /* ================= LOAD DELIVERIES ================= */

  async function loadDeliveries() {
    let results = [];
    let start = 0;
    const pageSize = 1000;

    while (true) {
      const { data, error } = await sb
        .from("deliveries")
        .select(`
          id,
          customer_name,
          customer_phone,
          delivery_address,
          notes,
          status,
          driver_id,
          amount,
          collected_amount,
          payment_method,
          payment_status,
          collected_at,
          created_at,
          delivered_at,
          drivers(profiles(full_name))
        `)
        .order("created_at", { ascending: false })
        .range(start, start + pageSize - 1);

      if (error) {
        $("deliveriesList").textContent =
          "Could not load deliveries: " + error.message;
        throw error;
      }

      const page = data || [];
      results = results.concat(page);

      if (page.length < pageSize) break;

      start += pageSize;
    }

    allDeliveries = results;

    updateDeliveryStats();
    renderDeliveries();
    renderPaymentSummary();
  }

  function updateDeliveryStats() {
    $("deliveryCount").textContent =
      allDeliveries.filter(delivery =>
        !["delivered", "cancelled"].includes(
          String(delivery.status).toLowerCase()
        )
      ).length;

    const today = new Date();

    const todayString = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0")
    ].join("-");

    const deliveredToday = allDeliveries.filter(delivery => {
      if (String(delivery.status).toLowerCase() !== "delivered") {
        return false;
      }

      if (!delivery.delivered_at) return false;

      const date = new Date(delivery.delivered_at);

      const localDate = [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
      ].join("-");

      return localDate === todayString;
    });

    $("todayCount").textContent = deliveredToday.length;
  }

  /* ================= DATE FILTER ================= */

  function getFilteredDeliveries() {
    const from = $("fromDate")?.value || "";
    const to = $("toDate")?.value || "";

    return allDeliveries.filter(delivery => {
      const date = String(delivery.created_at || "").slice(0, 10);

      if (from && date < from) return false;
      if (to && date > to) return false;

      return true;
    });
  }

  function getFilteredPayments() {
    const from = $("fromDate")?.value || "";
    const to = $("toDate")?.value || "";

    return allPayments.filter(payment => {
      const date = String(payment.collected_at || "").slice(0, 10);

      if (from && date < from) return false;
      if (to && date > to) return false;

      return true;
    });
  }

  /* ================= PAYMENT TRANSACTIONS ================= */

  async function loadPayments() {
    let results = [];
    let start = 0;
    const pageSize = 1000;

    try {
      while (true) {
        const { data, error } = await sb
          .from("delivery_payments")
          .select(`
            id,
            delivery_id,
            driver_id,
            collected_by,
            amount,
            payment_method,
            collected_at
          `)
          .order("collected_at", { ascending: false })
          .range(start, start + pageSize - 1);

        if (error) throw error;

        const page = data || [];
        results = results.concat(page);

        if (page.length < pageSize) break;

        start += pageSize;
      }

      allPayments = results;
      renderPaymentSummary();

      say("paymentReportMessage", "");

    } catch (error) {
      console.error("Payment loading error:", error);

      allPayments = [];
      renderPaymentSummary();

      say(
        "paymentReportMessage",
        "Could not load payment transactions: " + error.message,
        true
      );
    }
  }

  /* ================= DELIVERY REPORT ================= */

  function renderDeliveries() {
    const filtered = getFilteredDeliveries();

    if (!filtered.length) {
      $("deliveriesList").textContent = "No matching deliveries found.";
      return;
    }

    $("deliveriesList").innerHTML = `
      <table>
        <thead>
          <tr>
            <th>DATE</th>
            <th>CUSTOMER</th>
            <th>PHONE</th>
            <th>ADDRESS</th>
            <th>DRIVER</th>
            <th>STATUS</th>
            <th>ORDER AMOUNT</th>
            <th>COLLECTED</th>
            <th>OUTSTANDING</th>
            <th>PAYMENT STATUS</th>
          </tr>
        </thead>
        <tbody>
          ${filtered.map(delivery => `
            <tr>
              <td>${esc(formatDate(delivery.created_at))}</td>
              <td>${esc(delivery.customer_name)}</td>
              <td>${esc(delivery.customer_phone || "—")}</td>
              <td>${esc(delivery.delivery_address)}</td>
              <td>${esc(delivery.drivers?.profiles?.full_name || "Unassigned")}</td>
              <td>${statusLabel(delivery.status)}</td>
              <td>${esc(money(delivery.amount))}</td>
              <td>${esc(money(delivery.collected_amount))}</td>
              <td>${esc(money(outstanding(delivery)))}</td>
              <td>${statusLabel(delivery.payment_status)}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    `;
  }

  /* ================= PAYMENT SUMMARY ================= */

  function renderPaymentSummary() {
    const payments = getFilteredPayments();

    const totals = {
      cash: 0,
      online: 0,
      card: 0
    };

    payments.forEach(payment => {
      const method = String(payment.payment_method || "").toLowerCase();

      if (Object.prototype.hasOwnProperty.call(totals, method)) {
        totals[method] += numberValue(payment.amount);
      }
    });

    const totalCollected =
      totals.cash + totals.online + totals.card;

    const pendingTotal = getFilteredDeliveries().reduce(
      (sum, delivery) => sum + outstanding(delivery),
      0
    );

    if ($("cashTotal")) $("cashTotal").textContent = money(totals.cash);
    if ($("onlineTotal")) $("onlineTotal").textContent = money(totals.online);
    if ($("cardTotal")) $("cardTotal").textContent = money(totals.card);

    if ($("totalCollected")) {
      $("totalCollected").textContent = money(totalCollected);
    }

    if ($("pendingTotal")) {
      $("pendingTotal").textContent = money(pendingTotal);
    }
  }

  $("reportBtn")?.addEventListener("click", () => {
    renderDeliveries();
    renderPaymentSummary();
  });

  $("fromDate")?.addEventListener("change", () => {
    renderDeliveries();
    renderPaymentSummary();
  });

  $("toDate")?.addEventListener("change", () => {
    renderDeliveries();
    renderPaymentSummary();
  });

  /* ================= CSV EXPORT ================= */

  $("csvBtn")?.addEventListener("click", () => {
    const rows = getFilteredDeliveries();

    if (!rows.length) {
      alert("No delivery records to export.");
      return;
    }

    const headers = [
      "Delivery ID",
      "Created Date",
      "Customer",
      "Phone",
      "Address",
      "Driver",
      "Status",
      "Order Amount",
      "Collected Amount",
      "Outstanding Amount",
      "Payment Status",
      "Delivered Date",
      "Notes"
    ];

    const lines = [
      headers.map(csvEscape).join(","),
      ...rows.map(delivery => [
        delivery.id,
        delivery.created_at,
        delivery.customer_name,
        delivery.customer_phone,
        delivery.delivery_address,
        delivery.drivers?.profiles?.full_name || "Unassigned",
        delivery.status,
        numberValue(delivery.amount),
        numberValue(delivery.collected_amount),
        outstanding(delivery),
        delivery.payment_status,
        delivery.delivered_at,
        delivery.notes
      ].map(csvEscape).join(","))
    ];

    const blob = new Blob(
      ["\uFEFF" + lines.join("\r\n")],
      { type: "text/csv;charset=utf-8;" }
    );

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = "kg-burgers-delivery-report.csv";

    document.body.appendChild(link);
    link.click();
    link.remove();

    URL.revokeObjectURL(url);
  });

  /* ================= EXCEL EXPORT ================= */

  $("excelBtn")?.addEventListener("click", () => {
    try {
      if (!window.XLSX) {
        alert("Excel library is not loaded. Check your internet connection.");
        return;
      }

      const deliveries = getFilteredDeliveries();
      const payments = getFilteredPayments();

      if (!deliveries.length && !payments.length) {
        alert("No records available for this date range.");
        return;
      }

      const deliveryRows = deliveries.map(delivery => ({
        "Delivery ID": delivery.id,
        "Created Date": formatDate(delivery.created_at),
        "Customer": delivery.customer_name,
        "Phone": delivery.customer_phone || "",
        "Address": delivery.delivery_address,
        "Driver": delivery.drivers?.profiles?.full_name || "Unassigned",
        "Delivery Status": delivery.status,
        "Order Amount (LKR)": numberValue(delivery.amount),
        "Collected Amount (LKR)": numberValue(delivery.collected_amount),
        "Outstanding Amount (LKR)": outstanding(delivery),
        "Payment Status": delivery.payment_status || "pending",
        "Last Payment Method": delivery.payment_method || "",
        "Delivered Date": formatDate(delivery.delivered_at),
        "Notes": delivery.notes || ""
      }));

      const paymentRows = payments.map(payment => ({
        "Payment ID": payment.id,
        "Delivery ID": payment.delivery_id,
        "Driver ID": payment.driver_id,
        "Amount (LKR)": numberValue(payment.amount),
        "Payment Method": payment.payment_method,
        "Collected At": formatDate(payment.collected_at)
      }));

      const totals = {
        cash: 0,
        online: 0,
        card: 0
      };

      payments.forEach(payment => {
        const method = String(payment.payment_method || "").toLowerCase();

        if (Object.prototype.hasOwnProperty.call(totals, method)) {
          totals[method] += numberValue(payment.amount);
        }
      });

      const totalCollected =
        totals.cash + totals.online + totals.card;

      const pendingTotal = deliveries.reduce(
        (sum, delivery) => sum + outstanding(delivery),
        0
      );

      const summaryRows = [
        { "Payment Type": "Cash", "Amount (LKR)": totals.cash },
        { "Payment Type": "Online", "Amount (LKR)": totals.online },
        { "Payment Type": "Card", "Amount (LKR)": totals.card },
        { "Payment Type": "TOTAL COLLECTED", "Amount (LKR)": totalCollected },
        { "Payment Type": "PENDING COLLECTION", "Amount (LKR)": pendingTotal }
      ];

      const workbook = XLSX.utils.book_new();

      const deliverySheet = XLSX.utils.json_to_sheet(deliveryRows);
      const paymentSheet = XLSX.utils.json_to_sheet(paymentRows);
      const summarySheet = XLSX.utils.json_to_sheet(summaryRows);

      XLSX.utils.book_append_sheet(
        workbook,
        deliverySheet,
        "Delivery Report"
      );

      XLSX.utils.book_append_sheet(
        workbook,
        paymentSheet,
        "Payment Transactions"
      );

      XLSX.utils.book_append_sheet(
        workbook,
        summarySheet,
        "Payment Summary"
      );

      const from = $("fromDate")?.value || "all";
      const to = $("toDate")?.value || "all";

      XLSX.writeFile(
        workbook,
        `KG-Burgers-Report-${from}-to-${to}.xlsx`
      );

    } catch (error) {
      console.error("Excel export error:", error);
      alert("Excel export failed: " + error.message);
    }
  });

  /* ================= ADD DRIVER ================= */

  $("addDriverBtn").addEventListener("click", async () => {
    const full_name = $("driverName").value.trim();
    const phone = $("driverPhone").value.trim();
    const email = $("driverEmail").value.trim();
    const password = $("driverPassword").value;
    const preferred_language = $("driverLanguage").value;
    const registration_no = $("vehicleRegistration").value.trim();
    const vehicle_type = $("vehicleType").value;

    if (
      !full_name ||
      !email ||
      password.length < 8 ||
      !registration_no ||
      !vehicle_type
    ) {
      say(
        "driverMessage",
        "Enter name, email, password (minimum 8 characters), vehicle number and vehicle type.",
        true
      );
      return;
    }

    setButtonLoading("addDriverBtn", true, "CREATING ACCOUNT...");
    say("driverMessage", "Creating driver and vehicle...");

    try {
      const { data, error } = await sb.functions.invoke(
        "create-driver",
        {
          body: {
            full_name,
            phone,
            email,
            password,
            preferred_language,
            registration_no,
            vehicle_type
          }
        }
      );

      if (error) {
        let details = error.message;

        if (error.context?.json) {
          const response = await error.context.json().catch(() => null);
          details = response?.message || response?.error || details;
        }

        throw new Error(details);
      }

      if (data?.success !== true) {
        throw new Error(
          data?.message || data?.error || "Driver creation failed."
        );
      }

      say("driverMessage", "Driver and vehicle created successfully.");

      [
        "driverName",
        "driverPhone",
        "driverEmail",
        "driverPassword",
        "vehicleRegistration"
      ].forEach(id => {
        $(id).value = "";
      });

      $("vehicleType").value = "";

      await refresh();

    } catch (error) {
      console.error("Add driver error:", error);

      say(
        "driverMessage",
        "Could not add driver: " + error.message,
        true
      );

    } finally {
      setButtonLoading("addDriverBtn", false);
    }
  });

  /* ================= CREATE DELIVERY ================= */

  $("createDelivery").addEventListener("click", async () => {
    if (!currentUser) {
      say("deliveryMessage", "Please sign in again.", true);
      return;
    }

    const driverId = $("driverSelect").value;
    const amountInput = $("deliveryAmount");

    if (!amountInput) {
      say("deliveryMessage", "Delivery amount input is missing from index.html.", true);
      return;
    }

    const amount = Number(amountInput.value);

    const payload = {
      customer_name: $("customerName").value.trim(),
      customer_phone: $("customerPhone").value.trim() || null,
      delivery_address: $("deliveryAddress").value.trim(),
      notes: $("deliveryNotes").value.trim() || null,
      driver_id: driverId || null,
      amount: amount,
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

    if (!Number.isFinite(amount) || amount <= 0) {
      say(
        "deliveryMessage",
        "Enter a valid order amount greater than zero.",
        true
      );
      return;
    }

    setButtonLoading("createDelivery", true, "CREATING DELIVERY...");
    say("deliveryMessage", "Saving delivery...");

    try {
      const { data: delivery, error } = await sb
        .from("deliveries")
        .insert(payload)
        .select("id")
        .single();

      if (error) throw error;

      if (driverId) {
        say("deliveryMessage", "Delivery created. Sending driver notification...");

        const { data: notification, error: notificationError } =
          await sb.functions.invoke("notify-driver", {
            body: {
              delivery_id: delivery.id
            }
          });

        if (notificationError) {
          console.error("Notification error:", notificationError);

          say(
            "deliveryMessage",
            "Delivery created and assigned, but notification failed. Check Firebase configuration.",
            true
          );

        } else if (notification?.success === true) {
          say(
            "deliveryMessage",
            "Delivery assigned successfully. Driver notification sent!"
          );

        } else {
          say(
            "deliveryMessage",
            "Delivery assigned, but notification was not sent: " +
              (notification?.message || "No FCM token registered.")
          );
        }

      } else {
        say(
          "deliveryMessage",
          "Delivery created successfully. No driver assigned."
        );
      }

      [
        "customerName",
        "customerPhone",
        "deliveryAddress",
        "deliveryNotes",
        "deliveryAmount"
      ].forEach(id => {
        if ($(id)) $(id).value = "";
      });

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

  /* ================= LIVE GPS MAP ================= */

  function initializeMap() {
    if (map || !window.L) return;

    map = L.map("map").setView([7.8731, 80.7718], 7);

    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19
    }).addTo(map);

    setTimeout(() => map.invalidateSize(), 300);
  }

  async function loadGPS() {
    if (!map) initializeMap();
    if (!map) return;

    const { data, error } = await sb
      .from("gps_locations")
      .select(`
        id,
        driver_id,
        latitude,
        longitude,
        accuracy_m,
        speed_kmh,
        heading,
        recorded_at,
        drivers(profiles(full_name,phone))
      `)
      .order("recorded_at", { ascending: false })
      .limit(200);

    if (error) {
      $("gpsList").textContent = "Could not load GPS: " + error.message;
      console.error("GPS error:", error);
      return;
    }

    const latestByDriver = new Map();

    (data || []).forEach(location => {
      if (!latestByDriver.has(location.driver_id)) {
        latestByDriver.set(location.driver_id, location);
      }
    });

    const locations = Array.from(latestByDriver.values());

    gpsMarkers.forEach(marker => map.removeLayer(marker));
    gpsMarkers = [];

    if (!locations.length) {
      $("gpsList").textContent = "No driver GPS locations received yet.";
      return;
    }

    const validPoints = [];

    locations.forEach(location => {
      const lat = Number(location.latitude);
      const lng = Number(location.longitude);

      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 || lat > 90 ||
        lng < -180 || lng > 180
      ) return;

      const name = location.drivers?.profiles?.full_name || "Driver";
      const phone = location.drivers?.profiles?.phone || "—";

      const marker = L.marker([lat, lng]).addTo(map);

      marker.bindPopup(`
        <div class="gps-popup">
          <strong>${esc(name)}</strong><br>
          Phone: ${esc(phone)}<br>
          Latitude: ${lat.toFixed(6)}<br>
          Longitude: ${lng.toFixed(6)}<br>
          Speed: ${esc(location.speed_kmh ?? "—")} km/h<br>
          Accuracy: ${esc(location.accuracy_m ?? "—")} m<br>
          Updated: ${esc(formatDate(location.recorded_at))}
        </div>
      `);

      gpsMarkers.push(marker);
      validPoints.push([lat, lng]);
    });

    if (validPoints.length === 1) {
      map.setView(validPoints[0], 15);
    } else if (validPoints.length > 1) {
      map.fitBounds(validPoints, { padding: [30, 30] });
    }

    $("gpsList").innerHTML = `
      <table>
        <thead>
          <tr>
            <th>DRIVER</th>
            <th>PHONE</th>
            <th>LATITUDE</th>
            <th>LONGITUDE</th>
            <th>SPEED</th>
            <th>LAST UPDATE</th>
          </tr>
        </thead>
        <tbody>
          ${locations.map(location => `
            <tr>
              <td>${esc(location.drivers?.profiles?.full_name || "Driver")}</td>
              <td>${esc(location.drivers?.profiles?.phone || "—")}</td>
              <td>${esc(location.latitude)}</td>
              <td>${esc(location.longitude)}</td>
              <td>${esc(location.speed_kmh ?? "—")} km/h</td>
              <td>${esc(formatDate(location.recorded_at))}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    `;
  }

  /* ================= GPS HISTORY ================= */

  async function loadGPSHistory() {
    const driverId = $("historyDriver")?.value || "";
    const fromDate = $("historyFrom")?.value || "";
    const toDate = $("historyTo")?.value || "";

    const message = $("historyMessage");
    const list = $("historyList");

    if (!list || !message) return;

    message.textContent = "Loading GPS history...";
    list.textContent = "";

    try {
      let query = sb
        .from("gps_locations")
        .select(`
          id,
          driver_id,
          latitude,
          longitude,
          accuracy_m,
          speed_kmh,
          heading,
          recorded_at,
          drivers(profiles(full_name,phone))
        `)
        .order("recorded_at", { ascending: false })
        .limit(1000);

      if (driverId) {
        query = query.eq("driver_id", driverId);
      }

      if (fromDate) {
        query = query.gte(
          "recorded_at",
          new Date(fromDate + "T00:00:00").toISOString()
        );
      }

      if (toDate) {
        const endDate = new Date(toDate + "T00:00:00");
        endDate.setDate(endDate.getDate() + 1);

        query = query.lt(
          "recorded_at",
          endDate.toISOString()
        );
      }

      const { data, error } = await query;

      if (error) throw error;

      if (!data || data.length === 0) {
        message.textContent = "No GPS history found.";
        list.textContent = "No matching GPS records.";
        return;
      }

      message.textContent = `${data.length} GPS records found.`;

      list.innerHTML = `
        <table>
          <thead>
            <tr>
              <th>DRIVER</th>
              <th>PHONE</th>
              <th>LATITUDE</th>
              <th>LONGITUDE</th>
              <th>SPEED</th>
              <th>ACCURACY</th>
              <th>RECORDED AT</th>
            </tr>
          </thead>
          <tbody>
            ${data.map(location => `
              <tr>
                <td>${esc(location.drivers?.profiles?.full_name || "Driver")}</td>
                <td>${esc(location.drivers?.profiles?.phone || "—")}</td>
                <td>${esc(location.latitude)}</td>
                <td>${esc(location.longitude)}</td>
                <td>${esc(location.speed_kmh ?? "—")} km/h</td>
                <td>${esc(location.accuracy_m ?? "—")} m</td>
                <td>${esc(formatDate(location.recorded_at))}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      `;

    } catch (error) {
      console.error("GPS history error:", error);

      message.textContent = "Could not load GPS history.";
      list.textContent = error.message;
    }
  }

  $("historySearchBtn")?.addEventListener(
    "click",
    loadGPSHistory
  );

  /* ================= LOGOUT ================= */

  $("logoutBtn").addEventListener("click", async () => {
    const button = $("logoutBtn");
    button.disabled = true;

    try {
      if (refreshTimer) {
        clearInterval(refreshTimer);
        refreshTimer = null;
      }

      const { error } = await sb.auth.signOut();

      if (error) throw error;

      location.reload();

    } catch (error) {
      console.error("Logout error:", error);
      button.disabled = false;
      alert("Sign out failed: " + error.message);
    }
  });

  /* ================= SESSION RESTORE ================= */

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

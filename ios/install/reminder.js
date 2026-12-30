(() => {
  const button = document.getElementById("reminder");

  function calendar(now) {
    // A floating local time keeps the reminder at 10 am across clock changes.
    const first = new Date(now);
    first.setHours(10, 0, 0, 0);
    first.setDate(first.getDate() + 6);
    const two = n => String(n).padStart(2, "0");
    const date = first.getFullYear() + two(first.getMonth() + 1) + two(first.getDate());
    const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    return [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//Vera//SideStore Reminder//EN",
      "BEGIN:VEVENT",
      `UID:${crypto.randomUUID()}@vera-install.pages.dev`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${date}T100000`,
      "RRULE:FREQ=DAILY;INTERVAL=6",
      "SUMMARY:Refresh Vera and SideStore",
      "DESCRIPTION:Connect to Wi-Fi and turn on SideStore's local VPN.\\n",
      " Open My Apps in SideStore and tap Refresh All.",
      "TRANSP:TRANSPARENT",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "TRIGGER:PT0S",
      "DESCRIPTION:Refresh Vera and SideStore on Wi-Fi with the local VPN on.",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
      ""
    ].join("\r\n");
  }

  button.addEventListener("click", () => {
    const file = new Blob([calendar(new Date())], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = "Vera-refresh.ics";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  });
  button.hidden = false;
})();

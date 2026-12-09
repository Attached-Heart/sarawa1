/* theme.js — يطبّق على الصفحات الثابتة (الخصوصية، الشروط، حذف البيانات) نفس ثيم الموقع:
   الوضع الليلي (dk) ولون التطبيق (ac) وحجم الخط (fz) من نفس مفاتيح localStorage التي يستخدمها index.html */
(function () {
  var AC = { green: "#1f8f5f", emerald: "#2e7d32", olive: "#6b8e23", teal: "#0f8b8d", sky: "#0288d1", blue: "#1d6fd8", indigo: "#3949ab", violet: "#7c4dff", purple: "#8e24aa", rose: "#d6336c", crimson: "#ad1457", red: "#c62828", orange: "#d9480f", gold: "#b7791f", brown: "#795548", slate: "#455a64", mint: "#12a37f", cyan: "#0097a7", navy: "#1a4a8a", royal: "#2f55d4", lavender: "#6f5fd0", pink: "#e0407b", coral: "#e0533d", copper: "#b4572f", maroon: "#7b1e2e", wine: "#6a1b4d", forest: "#1b5e20", lime: "#558b2f", sand: "#8d7a4f", charcoal: "#2b2f36" };
  var FZ = [.85, .92, 1, 1.15, 1.32], de = document.documentElement;
  function g(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  var d = g("dk");
  if (d === null ? matchMedia("(prefers-color-scheme:dark)").matches : d) de.classList.add("dark");
  var i = g("fz"); i = Number.isInteger(i) && i >= 0 && i < FZ.length ? i : 2;
  de.style.setProperty("--fz", FZ[i]);
  var c = AC[g("ac") || ""];
  if (c) {
    var s = document.createElement("style");
    s.textContent = ":root:root{--pri:" + c + ";--gbg:" + c + ";--grn:" + c + ";--acc:color-mix(in srgb," + c + " 45%,#fff);--head:color-mix(in srgb," + c + " 55%,#000);--bg:color-mix(in srgb," + c + " 7%,#fff);--card:color-mix(in srgb," + c + " 3%,#fff);--line:color-mix(in srgb," + c + " 22%,#fff);--mut:color-mix(in srgb," + c + " 30%,#666)}:root.dark:root{--pri:color-mix(in srgb," + c + " 75%,#fff);--head:color-mix(in srgb," + c + " 45%,#fff);--grn:color-mix(in srgb," + c + " 55%,#fff);--bg:color-mix(in srgb," + c + " 10%,#0e0e0e);--card:color-mix(in srgb," + c + " 14%,#141414);--line:color-mix(in srgb," + c + " 28%,#1a1a1a);--mut:color-mix(in srgb," + c + " 25%,#b5b5b5)}";
    document.head.appendChild(s);
    var m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = c;
  }
})();
/* سنة حقوق التذييل */
addEventListener("DOMContentLoaded",function(){document.querySelectorAll("[data-year]").forEach(function(e){e.textContent=new Date().getFullYear()})});

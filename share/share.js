"use strict";

const heading = document.getElementById("collection-name");
const itemCount = document.getElementById("item-count");
const notice = document.getElementById("notice");
const products = document.getElementById("products");
const card = document.getElementById("product-card");
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const catalogId = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/;
const maxSnapshotBytes = 256 * 1024;

async function readSnapshot(fragment) {
  const encoded = /^#v1\.([A-Za-z0-9_-]{1,6000})$/.exec(fragment)?.[1];
  if (!encoded) throw new Error("This collection link is incomplete or unsupported. Ask the sender for a fresh link.");
  if (typeof DecompressionStream !== "function") {
    throw new Error("Open this collection link in an up-to-date browser.");
  }
  try {
    const binary = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxSnapshotBytes) {
        await reader.cancel();
        throw new Error("Snapshot exceeds the size limit.");
      }
      text += decoder.decode(value, { stream: true });
    }
    return validateSnapshot(JSON.parse(text + decoder.decode()));
  } catch {
    throw new Error("This collection link couldn’t be opened. Ask the sender for a fresh link.");
  }
}

function validText(value, limit, allowEmpty = false) {
  return typeof value === "string" && value.length <= limit && (allowEmpty || value.trim().length > 0)
    && !/[\x00-\x1f\x7f-\x9f]/.test(value);
}

function validateSnapshot(value) {
  if (!Array.isArray(value) || value.length !== 2) throw new Error("Invalid snapshot.");
  const [name, items] = value;
  if (!validText(name, 60) || !Array.isArray(items) || items.length > 1000) throw new Error("Invalid list.");

  const seen = new Set();
  for (const item of items) {
    if (!Array.isArray(item) || item.length !== 5) throw new Error("Invalid item.");
    const [release, variant, quantity, title, color] = item;
    if (typeof release !== "string" || !catalogId.test(release)
        || typeof variant !== "string" || (variant && !catalogId.test(variant))
        || !Number.isInteger(quantity) || quantity < 1 || quantity > 999
        || !validText(title, 240) || !validText(color, 160, true)) {
      throw new Error("Invalid item details.");
    }
    const key = release + "\n" + variant;
    if (seen.has(key)) throw new Error("Repeated item.");
    seen.add(key);
  }
  return { name, items };
}

async function loadCatalog() {
  const response = await fetch("../catalog.json", { cache: "no-cache" });
  if (!response.ok) throw new Error("The catalog couldn’t be loaded.");
  const catalog = await response.json();
  if (catalog.version !== 1 || typeof catalog.barcodes !== "object" || !Array.isArray(catalog.unbarcoded_releases)) {
    throw new Error("Unsupported catalog.");
  }
  const byRelease = new Map();
  function add(match) {
    if (typeof match?.release?.id === "string") byRelease.set(match.release.id, match);
  }
  for (const address of Object.values(catalog.barcodes)) {
    for (const match of address.matches) add(match);
  }
  for (const match of catalog.unbarcoded_releases) add(match);
  return { byRelease, photos: catalog.photos };
}

function selectMarket(match, variant) {
  const exact = variant?.market;
  const general = match?.market;
  if (!exact || (exact.historical && general && !general.historical)) return general;
  return exact;
}

function addSource(list, url, label) {
  try {
    const source = new URL(url);
    if (source.protocol !== "https:" || source.username || source.password) return;
    const row = document.createElement("li");
    const link = document.createElement("a");
    link.href = source.href;
    link.textContent = label;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    row.append(link);
    list.append(row);
  } catch {
    // The catalog may omit a source link.
  }
}

function renderItem([releaseId, variantId, quantity, fallbackName, fallbackVariant], catalog) {
  const tile = card.content.cloneNode(true);
  const match = catalog?.byRelease.get(releaseId);
  const variant = variantId ? match?.variants?.find(row => row.id === variantId) : null;
  const name = match?.release?.name || fallbackName;
  const color = variant?.name || fallbackVariant || (match?.variants?.length ? "Color unspecified" : "");
  tile.querySelector(".product-name").textContent = name;
  const colorText = tile.querySelector(".variant");
  if (color) {
    colorText.textContent = color;
    colorText.hidden = false;
  }
  tile.querySelector(".quantity").textContent = "Qty " + quantity;

  const price = tile.querySelector(".msrp");
  const msrp = match?.release?.msrp_usd;
  price.textContent = Number.isFinite(msrp) ? dollars.format(msrp) : "Unavailable";
  price.classList.toggle("unpriced", !Number.isFinite(msrp));

  const estimate = selectMarket(match, variant);
  const market = tile.querySelector(".market");
  const priced = estimate?.currency === "USD" && Number.isSafeInteger(estimate.amount_minor)
    && estimate.amount_minor >= 0;
  market.textContent = priced ? dollars.format(estimate.amount_minor / 100) : "Unpriced";
  market.classList.toggle("unpriced", !priced);
  const marketNote = tile.querySelector(".market-note");
  if (priced) {
    const details = [];
    if (estimate.historical) details.push("Historical");
    if (estimate.basis === "related_release_sold_item_price_estimate") details.push("Related release");
    if (estimate.confidence === "low") details.push("Low confidence");
    if (/^\d{4}-\d{2}-\d{2}$/.test(estimate.newest_sale_on || "")) {
      details.push("Latest sale " + estimate.newest_sale_on);
    }
    marketNote.textContent = details.join(" · ");
    marketNote.hidden = details.length === 0;
  }

  const photo = variant?.photo || match?.photo;
  const image = tile.querySelector("img");
  const placeholder = tile.querySelector(".photo-placeholder");
  const thumbnail = catalog?.photos?.[photo?.asset];
  if (typeof thumbnail === "string" && thumbnail.startsWith("/9j/")) {
    image.alt = name;
    image.addEventListener("error", () => {
      image.hidden = true;
      placeholder.hidden = false;
    });
    image.src = "data:image/jpeg;base64," + thumbnail;
    image.hidden = false;
    placeholder.hidden = true;
  }

  const sources = tile.querySelector(".sources");
  const list = sources.querySelector("ul");
  if (photo) addSource(list, photo.source, photo.credit ? "Photo by " + photo.credit : "Photo source");
  if (priced) addSource(list, estimate.source_url, estimate.source_label || "Market estimate source");
  sources.hidden = list.childElementCount === 0;
  return tile;
}

async function render() {
  if (!location.hash) {
    notice.textContent = "Open the full collection link sent from Squish Catalog.";
    return;
  }
  let snapshot;
  try {
    snapshot = await readSnapshot(location.hash);
  } catch (error) {
    notice.textContent = error.message;
    return;
  }

  const { name, items } = snapshot;
  heading.textContent = name;
  document.title = name + " · Squish Catalog";
  const quantity = items.reduce((sum, item) => sum + item[2], 0);
  itemCount.textContent = quantity.toLocaleString("en-US") + (quantity === 1 ? " item" : " items");
  itemCount.hidden = false;
  if (items.length === 0) {
    notice.textContent = "This shared list is empty.";
    return;
  }
  notice.textContent = "Loading catalog photos and prices…";
  let catalog;
  try {
    catalog = await loadCatalog();
    notice.hidden = true;
  } catch {
    notice.textContent = "Photos and prices are temporarily unavailable. The shared items are shown below.";
  }
  const tiles = document.createDocumentFragment();
  for (const item of items) tiles.append(renderItem(item, catalog));
  products.append(tiles);
}

window.addEventListener("hashchange", () => location.reload());
void render();

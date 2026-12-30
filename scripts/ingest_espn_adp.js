const fs = require('fs');
const path = require('path');

const DRAFT_DATA_PATH = process.env.DRAFT_DATA_FILE || path.join(__dirname, '..', 'draft_data.json');

// Saved HTML of the Hashtag Hockey ADP page: node scripts/ingest_espn_adp.js <file.html>
const HASHTAG_PATH = process.argv[2] || process.env.HASHTAG_HTML || '';

function normalizeName(name) {
  if (!name) return '';
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // remove diacritics
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '') // strip punctuation and spaces
    .trim();
}

function parseHashtagHockey(html) {
  const map = new Map();
  // Split per <tr> so a nameless row cannot match across </tr> into the next player's <span>.
  for (const chunk of html.split(/<tr\b/i)) {
    const endIdx = chunk.search(/<\/tr>/i);
    const row = endIdx === -1 ? chunk : chunk.slice(0, endIdx);
    const attrMatch = row.match(
      /^\s*[^>]*\bdata-madp=[\x27\x22]([^\x27\x22]*)[\x27\x22]\s+data-yadp=[\x27\x22]([^\x27\x22]*)[\x27\x22]\s+data-eadp=[\x27\x22]([^\x27\x22]*)[\x27\x22]/i
    );
    const nameMatch = row.match(/<span class="d-none d-sm-inline">([^<]+)<\/span>/);
    if (!attrMatch || !nameMatch) continue;

    const rawName = nameMatch[1].trim();
    const eadp = parseFloat(attrMatch[3]);
    const yadp = parseFloat(attrMatch[2]);
    const madp = parseFloat(attrMatch[1]);
    const norm = normalizeName(rawName);

    map.set(norm, {
      name: rawName,
      espn: !isNaN(eadp) && eadp > 0 ? eadp : null,
      yahoo: !isNaN(yadp) && yadp > 0 ? yadp : null,
      blend: !isNaN(madp) && madp > 0 ? madp : null
    });
  }
  return map;
}

// ADP values from the source are plain numbers with at most one decimal place; anything
// else is a mis-split parse and must not reach the board.
function cleanAdp(v) {
  return v !== null && v !== undefined && Math.abs(Math.round(v * 10) / 10 - v) < 1e-9 ? v : null;
}

function run() {
  console.log('--- Ingesting ESPN ADP Data ---');
  if (!fs.existsSync(DRAFT_DATA_PATH)) {
    console.error('draft_data.json not found at', DRAFT_DATA_PATH);
    process.exit(1);
  }

  const draftData = JSON.parse(fs.readFileSync(DRAFT_DATA_PATH, 'utf8'));

  // Without usable input every player's ESPN/Yahoo ADP would be wiped below, so refuse before writing.
  if (!HASHTAG_PATH || !fs.existsSync(HASHTAG_PATH)) {
    console.error('Hashtag Hockey HTML not found; pass a saved-HTML path or set HASHTAG_HTML. draft_data.json left unchanged.');
    process.exit(1);
  }
  console.log('Parsing Hashtag Hockey data...');
  const hashtagMap = parseHashtagHockey(fs.readFileSync(HASHTAG_PATH, 'utf8'));
  console.log(`Found ${hashtagMap.size} players in Hashtag Hockey dataset.`);
  if (hashtagMap.size === 0) {
    console.error('No players parsed from the Hashtag Hockey HTML; draft_data.json left unchanged.');
    process.exit(1);
  }

  // Update draftData players
  const beforeEspnCount = draftData.players.filter((p) => p.adp && p.adp.espn != null).length;
  let matchedCount = 0;
  let espnCount = 0;

  for (const player of draftData.players) {
    const norm = normalizeName(player.n);
    const ht = hashtagMap.get(norm);

    const espnAdp = ht ? cleanAdp(ht.espn) : null;

    // Keep the board's own Yahoo ADP unless it is corrupt, then fall back to Hashtag Hockey
    let yahooAdp = cleanAdp(player.adp ? (player.adp.yahoo || null) : null);
    if (!yahooAdp && ht) yahooAdp = cleanAdp(ht.yahoo);

    let avgAdp = player.adp ? (player.adp.average || null) : null;
    if (ht && ht.blend) avgAdp = ht.blend;

    // Build updated adp object (stale ESPN values from earlier ingests are replaced)
    if (!player.adp) player.adp = {};
    delete player.adp.espn;
    delete player.adp.yahoo;
    if (espnAdp !== null) {
      player.adp.espn = espnAdp;
      espnCount++;
    }
    if (yahooAdp !== null) {
      player.adp.yahoo = yahooAdp;
    }
    if (avgAdp !== null) {
      player.adp.average = avgAdp;
    }

    if (espnAdp !== null || ht) {
      matchedCount++;
    }
  }

  // Update model config in draftData
  if (!draftData.config) draftData.config = {};
  if (!draftData.config.model) draftData.config.model = {};
  draftData.config.model.adp_source = 'espn';

  console.log(`Matched ${matchedCount} total players. Assigned ESPN ADP to ${espnCount} players.`);

  if (beforeEspnCount > 0 && espnCount < beforeEspnCount * 0.8) {
    console.error(
      `Refusing to write ${path.basename(DRAFT_DATA_PATH)}: ESPN ADP count would drop from ${beforeEspnCount} to ${espnCount} (< 80%). File left unchanged.`
    );
    process.exit(1);
  }

  // Write back to draft_data.json
  const updatedJson = JSON.stringify(draftData, null, 2);
  fs.writeFileSync(DRAFT_DATA_PATH, updatedJson, 'utf8');
  console.log('✓ Successfully wrote updated draft_data.json');
}

run();

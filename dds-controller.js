// dds-controller.js - Orchestration du calcul du double mort pour les donnes générées
//
// ===== ARCHITECTURE GÉNÉRALE =====
// Double mort = pour chaque case (couleur × déclarant), nombre de levées réalisables.
//
// Deux chemins de calcul, dans cet ordre de priorité :
//  1) SERVEUR (dispatchServer) : envoie les donnes par lots à une fonction serverless
//     (Vercel) qui exécute la même compilation Emscripten côté Node, sans les
//     contraintes mémoire du mobile. Prioritaire si DD_SERVER_URL est renseigné.
//  2) LOCAL (Web Workers, ou repli fil principal si indisponibles) : identique à
//     l'architecture d'origine, utilisée automatiquement si le serveur est injoignable
//     (hors-ligne, panne, DD_SERVER_URL vide) — utile notamment pour un usage au club
//     sans connexion fiable.
// Une fois le serveur en échec pour la session, on n'y retente plus (comme pour
// ddWorkerPoolFailed) : tout repasse en local pour le reste de la session.
//
// ===== POOL DE WORKERS (chemin local) =====
// - ddWorkerPool[] : liste de Workers actifs (croissance à la demande, plafonné à 8 ou nb cores)
// - ddWorkerBusy[] : booléens, suivi qui travaille
// - ddQueue[] : file partagée de {"id", "pbn"} à traiter (commune aux deux chemins)
// - ddInFlight (Set) : IDs actuellement en attente ou en cours (anti-doublon)
// Quand un worker fini, il repioche automatiquement dans la queue (dispatch()).
//
// ===== RÉSULTATS ET STOCKAGE =====
// Résultat d'un calcul : stocké dans generatedDeals[id]._ddTable = table (objet structuré).
// Table format : { strain: { pos: tricks } } où strain ∈ {N,S,H,D,C} et pos ∈ {N,S,E,W}.
// Affiché via buildDDTableHTML(table, dealIdx), qui met en évidence le meilleur contrat.
// applyResult(id, table, errorMessage) est le point d'entrée UNIQUE quelle que soit la
// provenance du résultat (serveur, worker, ou fil principal).
//
// ===== MISE EN ÉVIDENCE (color-coding du meilleur contrat) =====
// Calcul par CAMP (NS vs EW indépendamment) et par PALIER (chelem > manche > partielle).
// Palier "palier le plus haut du camp" est affiché :
//  - Cases au meilleur score du palier : vert vif (dd-best-contract)
//  - Autres du même palier et même camp (manche/chelem seulement) : vert terne (dd-secondary-contract)
//  - Tout le reste (paliers inférieur, l'autre camp) : pas d'highlight
// Partielle : seule la meilleure est marquée (pas de secondaire).
// Ce pattern évite que EW écrase NS ou vice-versa dans la même table.
//
// ===== DOUBLE MORT & GÉNÉRATION =====
// - Déclenché manuellement via boutons (jamais auto après génération).
// - Bouton global : "🧮 Calculer le double mort" (toutes les donnes sans _ddTable).
// - Bouton par carte : "🧮 Calculer" (cette donne seule, si pas déjà _ddTable).
// - `resetDoubleDummyForNewGeneration()` appelé par renderDeals(append=false) : réinitialise
//   la file et ignore les résultats en vol de l'ancienne génération.
// - Mode "ajout" (append=true dans renderDeals) : ne réinitialise PAS → calculs en vol
//   pour l'ancienne génération restent valables, nouvelles donnes débutent leur propre cycle.
//
// ===== FALLBACK MONO-THREAD (dernier recours, si serveur ET Workers indisponibles) =====
// Si Web Workers échouent (file://), calcul sur le fil principal en chunks via requestIdleCallback.
// Banneau d'avertissement et logs en console. Raison : Web Workers ne chargent pas les scripts
// via file:// (sécurité navigateur). Solution : lancer via serveur local (python3 -m http.server).
//
// ===== DÉPENDANCES =====
// - dds-worker.js : Web Worker chargeant dds-lib.js et exécutant generateDDTable(pbn)
// - dds-lib.js : Compilation Emscripten de libdds (Bo Haglund)
// - api/dds.js : même calcul, côté serveur (fonction Vercel), voir DD_SERVER_URL ci-dessous
// - generator.js : generatedDeals[], getDealerAndVulnerability(), buildDDTableHTML()

const STRAIN_ORDER = ['N', 'S', 'H', 'D', 'C'];
const STRAIN_DISPLAY = {
    N: { label: 'SA', class: '' },
    S: { label: '♠', class: 'spades' },
    H: { label: '♥', class: 'hearts' },
    D: { label: '♦', class: 'diamonds' },
    C: { label: '♣', class: 'clubs' }
};
const DD_POSITIONS = ['N', 'S', 'E', 'W'];

// ===== Calcul du score du meilleur contrat par case =====
//
// Pour chaque case (couleur x déclarant), on suppose que le camp du déclarant enchérit
// exactement au palier permis par le nombre de levées trouvées par le double mort (ni plus,
// ni moins de risque : le palier qui réalise tout juste le contrat, sans chute ni levée de
// mieux non demandée). On calcule alors le score de duplicate correspondant (barème SEF/FFB
// standard, non contré), en tenant compte de la vulnérabilité du camp concerné pour cette
// donne. La case dont le score est le plus élevé sur toute la table est mise en évidence.

function trickPoints(strain, level) {
    if (strain === 'N') return 40 + (level - 1) * 30;
    if (strain === 'H' || strain === 'S') return level * 30;
    return level * 20; // C ou D
}

// Score total du contrat tout juste réalisé à ce palier (barème SEF/FFB standard, non contré),
// selon la vulnérabilité du camp concerné.
function contractScoreFromTrickPoints(trickPts, level, vulnerable) {
    let total = trickPts;
    total += trickPts >= 100 ? (vulnerable ? 500 : 300) : 50; // prime de manche ou de partielle
    if (level === 6) total += vulnerable ? 750 : 500;         // petit chelem
    else if (level === 7) total += vulnerable ? 1500 : 1000;  // grand chelem
    return total;
}

// Calcule, pour chaque case de la table, son score et son "palier" (chelem / manche / partielle).
// Le palier le plus rentable est déterminé SÉPARÉMENT pour chaque camp (NS et EW), puisque ce sont
// deux enchères indépendantes (l'un ne joue pas le contrat de l'autre) : le meilleur contrat NS
// n'a aucune raison d'être éclipsé par un meilleur score côté EW, et inversement.
//
// Pour un camp donné : chelem prime sur manche, qui prime sur partielle. Seules les cases du
// palier le plus haut atteint par CE camp sont mises en évidence : la ou les meilleures en vert,
// les autres cases gagnantes du même palier (moins rentables) en vert plus terne — sauf au palier
// "partielle", qui n'a pas de prime notable : on y marque uniquement la ou les meilleures cases,
// sans dégradé secondaire pour les autres partielles.
function computeDDScores(table, dealIdx) {
    const { vulnerable } = typeof getDealMetadata === 'function' ? getDealMetadata(generatedDeals[dealIdx], dealIdx + 1) : getDealerAndVulnerability(dealIdx + 1);
    const nsVuln = (vulnerable === 'NS' || vulnerable === 'Both');
    const ewVuln = (vulnerable === 'EW' || vulnerable === 'Both');

    const info = {};
    const bySide = { NS: [], EW: [] };

    for (const strain of STRAIN_ORDER) {
        info[strain] = {};
        for (const pos of DD_POSITIONS) {
            const side = (pos === 'N' || pos === 'S') ? 'NS' : 'EW';
            const tricks = table[strain][pos];
            const level = tricks - 6;

            let score = null;
            let tier = null;
            if (level >= 1) {
                const trickPts = trickPoints(strain, level);
                score = contractScoreFromTrickPoints(trickPts, level, side === 'NS' ? nsVuln : ewVuln);
                tier = level >= 6 ? 'slam' : (trickPts >= 100 ? 'game' : 'partial');
            }

            info[strain][pos] = { score, tier, side };
            if (tier) bySide[side].push({ score, tier });
        }
    }

    const sideSummary = {};
    for (const side of ['NS', 'EW']) {
        const cells = bySide[side];
        let activeTier = null;
        if (cells.some(c => c.tier === 'slam')) activeTier = 'slam';
        else if (cells.some(c => c.tier === 'game')) activeTier = 'game';
        else if (cells.some(c => c.tier === 'partial')) activeTier = 'partial';

        let bestScore = null;
        if (activeTier) {
            bestScore = Math.max(...cells.filter(c => c.tier === activeTier).map(c => c.score));
        }

        sideSummary[side] = { activeTier, bestScore };
    }

    return { info, sideSummary };
}

// ===== FILTRE D'AFFICHAGE PAR PALIER (manche / chelem) =====
//
// Filtre purement visuel, appliqué APRÈS coup sur les donnes dont le double mort a déjà été
// calculé (deal._ddTable) : ne masque/affiche que les cartes déjà rendues par renderDeals(),
// ne relance jamais de calcul. Une donne pas encore calculée est masquée tant qu'un filtre
// (autre que "Toutes") est actif, puisqu'on ne peut pas savoir si elle est éligible.
//
// Pourquoi pas une contrainte à la génération ? Le double mort se calcule via les Workers
// (async) ou, en repli, via appel synchrone sur le fil principal — dans les deux cas
// incompatible avec la boucle serrée generateDeal()/checkAllConstraints() qui teste des
// centaines de milliers de donnes candidates. Comme les donnes manche/chelem sont plus rares
// que les donnes quelconques, contraindre à la génération multiplierait les tentatives (donc
// les calculs DD complets) par un facteur élevé, avec un risque de blocage. Filtrer après
// coup reste rapide et cohérent avec le flux existant (calcul DD toujours manuel, jamais
// automatique).

// Palier requis pour la manche selon la couleur : 3SA (9 levées), 4 à majeure (10 levées),
// 5 à mineure (11 levées).
function gameThreshold(strain) {
    if (strain === 'N') return 9;
    if (strain === 'H' || strain === 'S') return 10;
    return 11; // D ou C
}

// Donne, pour chaque camp (NS et EW), le plus grand nombre de levées réalisables toutes
// couleurs confondues (SA, ♠, ♥, ♦, ♣) et déclarants confondus (N ou S pour NS, E ou W pour EW).
function dealMaxTricksBySide(table) {
    let ns = 0, ew = 0;
    for (const strain of STRAIN_ORDER) {
        for (const pos of DD_POSITIONS) {
            const tricks = table[strain][pos];
            if (pos === 'N' || pos === 'S') {
                if (tricks > ns) ns = tricks;
            } else {
                if (tricks > ew) ew = tricks;
            }
        }
    }
    return { NS: ns, EW: ew };
}

// Donne, pour chaque camp, si la manche est réalisable dans AU MOINS UNE couleur, en tenant
// compte du palier propre à chaque couleur (contrairement au chelem, "manche" n'est pas un
// simple seuil de levées uniforme : 9 levées suffisent à SA mais pas à trèfle).
function dealSideReachesGame(table) {
    let nsGame = false, ewGame = false;
    for (const strain of STRAIN_ORDER) {
        const threshold = gameThreshold(strain);
        for (const pos of DD_POSITIONS) {
            if (table[strain][pos] >= threshold) {
                if (pos === 'N' || pos === 'S') nsGame = true;
                else ewGame = true;
            }
        }
    }
    return { NS: nsGame, EW: ewGame };
}

// mode : 'all' (pas de filtre), 'partial' (partielle uniquement, aucun camp n'atteint la
// manche), 'game' (manche ou mieux, 3SA/4M/5m — un chelem satisfait forcément aussi le seuil
// de manche dans sa couleur), 'slam12' (petit ou grand chelem, 12+ levées), 'slam13' (grand
// chelem uniquement, 13 levées).
function dealMeetsSlamFilter(deal, mode) {
    if (mode === 'all') return true;
    if (!deal._ddTable) return false; // double mort pas encore calculé : on ne peut pas juger

    if (mode === 'partial') {
        const { NS, EW } = dealSideReachesGame(deal._ddTable);
        return !NS && !EW;
    }

    if (mode === 'game') {
        const { NS, EW } = dealSideReachesGame(deal._ddTable);
        return NS || EW;
    }

    const { NS, EW } = dealMaxTricksBySide(deal._ddTable);
    const threshold = mode === 'slam13' ? 13 : 12;
    return NS >= threshold || EW >= threshold;
}

// Applique le filtre courant (sélecteur #dealSlamFilter) à toutes les cartes déjà rendues,
// sans jamais réécrire le DOM ni relancer de calcul. À appeler après renderDeals() et après
// chaque résultat DD reçu (applyResult), pour que les cartes apparaissent/disparaissent au
// fur et à mesure que leur double mort devient disponible.
// Un balayage complet seulement lors d'un changement de filtre ou de rendu.
let ddFilterState = null;
function getFilterCardState(idx, mode) {
    const deal = generatedDeals[idx];
    if (!deal) return { visible: 0, pending: 0, running: 0 };
    const visible = dealMeetsSlamFilter(deal, mode) ? 1 : 0;
    const pending = mode !== 'all' && !deal._ddTable ? 1 : 0;
    const running = pending && ddInFlight.has(idx) ? 1 : 0;
    const card = document.getElementById('deal-card-' + idx);
    if (card) card.style.display = visible ? '' : 'none';
    return { visible, pending, running };
}
function renderFilterCount(state) {
    const countEl = document.getElementById('dealFilterCount');
    if (!countEl) return;
    if (state.mode === 'all') { countEl.textContent = ''; return; }
    let txt = state.visible + ' / ' + generatedDeals.length + ' donne(s) affichée(s)';
    if (state.running > 0) txt += ' — ' + state.running + ' en cours de calcul';
    if (state.pending > state.running) txt += ' — ' + (state.pending - state.running) + ' non calculée(s)';
    countEl.textContent = txt;
}
function applyDealFilter() {
    if (!generatedDeals) return;
    const mode = document.getElementById('dealSlamFilter')?.value || 'all';
    const state = { mode, cards: [], visible:0, pending:0, running:0 };
    generatedDeals.forEach((deal, idx) => {
        const card = getFilterCardState(idx,mode);
        state.cards.push(card);
        for (const k of ['visible','pending','running']) state[k] += card[k];
    });
    ddFilterState = state;
    renderFilterCount(state);
}
function refreshFilterCards(indices) {
    const mode = document.getElementById('dealSlamFilter')?.value || 'all';
    if (!ddFilterState || ddFilterState.mode !== mode || ddFilterState.cards.length !== generatedDeals.length) {
        applyDealFilter(); return;
    }
    const state = ddFilterState;
    for (const idx of indices) {
        const previous = state.cards[idx];
        if (!previous) continue;
        const next = getFilterCardState(idx, mode);
        for (const k of ['visible','pending','running']) state[k] += next[k] - previous[k];
        state.cards[idx] = next;
    }
    renderFilterCount(state);
}

// file:// ne permet généralement pas de créer des Web Workers : autant le savoir avant
// même d'essayer, plutôt que de tenter puis échouer silencieusement à chaque calcul.
const DD_FILE_PROTOCOL = (typeof location !== 'undefined' && location.protocol === 'file:');

let ddWorkerPool = [];
let ddWorkerBusy = [];           // ddWorkerBusy[i] = true si le worker i traite une donne
let ddWorkerPoolFailed = DD_FILE_PROTOCOL;
let ddFallbackNoticeShown = false;
let ddMainThreadRunning = false;

let ddQueue = [];                // file d'attente partagée : { id, pbn }
const ddInFlight = new Set();    // ids actuellement en file ou en cours de calcul (anti-doublon)
const ddItemGeneration = new Map(); // id -> objet tâche unique (identité et génération)
let ddCurrentGenerationId = 0;   // incrémenté à chaque nouvelle génération de donnes

// Suivi de progression pour le job global ("Calculer le double mort" pour toutes les donnes) ;
// les calculs individuels n'affichent pas de barre de progression.
let ddBatchTotal = 0;
let ddBatchDone = 0;
let ddBatchFailed = 0;
let ddBatchActive = false;
const ddBatchPending = new Set();

// Taille maximale du pool : un worker par cœur logique disponible, plafonné à 8.
// La taille réelle grandit progressivement selon le travail en attente (voir dispatch),
// pour ne pas payer le coût de démarrage de 8 workers quand une seule donne est demandée.
//
// Chaque worker charge sa propre copie de dds-lib.js, qui réserve ~256 Mo de heap WASM
// dès son chargement (TOTAL_MEMORY fixe, pas de ALLOW_MEMORY_GROWTH). Sur PC ça ne pose
// aucun souci, mais sur mobile (limite mémoire d'onglet souvent < 1,5-2 Go sur iOS Safari
// notamment) un pool de 6-8 workers peut à lui seul dépasser 2 Go et faire tuer l'onglet
// par l'OS, ce qui se manifeste par un rechargement brutal de la page. On plafonne donc
// beaucoup plus bas sur mobile.
function isMobileDevice() {
    if (typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent || '';
    // navigator.platform === 'MacIntel' + maxTouchPoints > 1 : iPad en mode "desktop" (iPadOS)
    const iPadOS = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
    return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || iPadOS;
}

function getMaxPoolSize() {
    const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) ? navigator.hardwareConcurrency : 4;
    const cap = isMobileDevice() ? 2 : 8;
    return Math.max(1, Math.min(cores, cap));
}

function ensureWorkerPool(size) {
    while (ddWorkerPool.length < size) {
        const idx = ddWorkerPool.length;
        const worker = new Worker('dds-worker.js');
        worker.onmessage = (event) => { if (ddWorkerPool[idx] === worker) handleWorkerMessage(idx, event.data); };
        worker.onerror = (event) => { if (ddWorkerPool[idx] === worker) handleWorkerFatal(idx, event && event.message); };
        ddWorkerPool.push(worker);
        ddWorkerBusy.push(false);
    }
}

// Construit la chaîne PBN d'une donne (même format que celui utilisé pour l'export)
function dealToPBNString(deal) {
    const hands = ['N', 'E', 'S', 'W'].map(pos => {
        return SUITS.map(suit => deal[pos][suit].join('')).join('.');
    }).join(' ');
    return 'N:' + hands;
}

function buildDDTableHTML(table, dealIdx) {
    if (!table) return '';
    const { info, sideSummary } = computeDDScores(table, dealIdx);
    const rows = STRAIN_ORDER.map(strain => {
        const strainInfo = STRAIN_DISPLAY[strain];
        const cells = DD_POSITIONS.map(pos => {
            const cellInfo = info[strain][pos];
            const summary = sideSummary[cellInfo.side];
            let cls = '';
            if (summary.activeTier && cellInfo.tier === summary.activeTier) {
                if (cellInfo.score === summary.bestScore) {
                    cls = ' class="dd-best-contract"';
                } else if (summary.activeTier !== 'partial') {
                    cls = ' class="dd-secondary-contract"';
                }
            }
            return `<td${cls}>${table[strain][pos]}</td>`;
        }).join('');
        return `<tr><th class="${strainInfo.class}">${strainInfo.label}</th>${cells}</tr>`;
    }).join('');
    return `
        <table class="dd-table">
            <thead>
                <tr><th></th>${DD_POSITIONS.map(p => `<th>${p}</th>`).join('')}</tr>
            </thead>
            <tbody>${rows}</tbody>
        </table>
    `;
}

function setDDCellContent(idx, html) {
    const el = document.getElementById(`dd-table-${idx}`);
    if (el) el.innerHTML = html;
}

// Placeholder par défaut d'une carte de donne : un bouton pour lancer le calcul de CETTE
// donne uniquement (le calcul n'est jamais automatique).
function ddPlaceholderHTML(idx) {
    return `<button type="button" class="btn btn-secondary dd-compute-btn" onclick="computeDoubleDummyForDeal(${idx})">🧮 Calculer le double mort</button>`;
}

function ddLoadingHTML(label) {
    return `<div class="dd-table-placeholder">⏳ ${label || 'Calcul...'}</div>`;
}

function ddCardContent(deal, idx) {
    if (deal._ddTable) return buildDDTableHTML(deal._ddTable, idx);
    if (ddInFlight.has(idx)) return ddLoadingHTML('Calcul...');
    if (deal._ddError) return '<div class="dd-table-error">Erreur de calcul</div>' + ddPlaceholderHTML(idx);
    return ddPlaceholderHTML(idx);
}

function ensureDDProgressElement() {
    let bar = document.getElementById('ddProgressBar');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'ddProgressBar';
    bar.className = 'dd-progress-bar';
    const actions = document.querySelector('#resultsPanel .header-actions');
    if (actions) actions.parentNode.insertBefore(bar, actions.nextSibling);
    return bar;
}

// Le bouton d'arrêt occupe le même emplacement que celui de lancement.
function setDDBatchButtonState(active) {
    const cancelBtn = document.getElementById('ddCancelBtn');
    const startBtn = document.getElementById('ddStartBtn');
    if (cancelBtn) cancelBtn.style.display = active ? '' : 'none';
    if (startBtn) startBtn.style.visibility = active ? 'hidden' : '';
}

function updateDDProgress() {
    if (!ddBatchActive) return;
    const bar = document.getElementById('ddProgressBar');
    if (!bar) return;

    if (ddBatchDone >= ddBatchTotal) {
        const suffix = ddBatchFailed > 0 ? ` (${ddBatchFailed} erreur(s))` : '';
        bar.textContent = `✓ Double mort calculé pour ${ddBatchTotal} donne(s)${suffix}`;
        ddBatchActive = false;
        setDDBatchButtonState(false);
        setTimeout(() => {
            if (bar.textContent.startsWith('✓')) bar.style.display = 'none';
        }, 4000);
    } else {
        bar.style.display = 'block';
        setDDBatchButtonState(true);
        const modeSuffix = ddServerFailed && ddWorkerPoolFailed ? ' (mode séquentiel, un seul cœur)' : '';
        bar.textContent = `⏳ Calcul du double mort...${modeSuffix} ${ddBatchDone} / ${ddBatchTotal}`;
    }
}

// Explique une seule fois, en console et dans l'UI, pourquoi le calcul tourne en mode
// séquentiel (un seul cœur) plutôt qu'en parallèle sur plusieurs Workers.
function notifyDDFallback(reason) {
    console.warn(
        `[double mort] Calcul parallèle indisponible (${reason}) — repli sur un seul cœur, ce qui est plus lent. ` +
        `Pour activer le calcul multi-cœurs, ouvre la page via un petit serveur local (ex: "python3 -m http.server" ` +
        `puis http://localhost:8000/) plutôt qu'en double-cliquant sur le fichier.`
    );

    if (ddFallbackNoticeShown) return;
    ddFallbackNoticeShown = true;

    const banner = document.createElement('div');
    banner.className = 'dd-fallback-notice';
    banner.innerHTML = `
        ⚠️ Repli sur le calcul local du double mort. Si les Web Workers sont indisponibles, le calcul se fait sur un seul cœur.
        <button type="button" class="dd-fallback-notice-close" onclick="this.parentElement.remove()">✕</button>
    `;
    const actions = document.querySelector('#resultsPanel .header-actions');
    if (actions) actions.parentNode.insertBefore(banner, actions.nextSibling);
}

// ===== Calcul via serveur (chemin prioritaire) =====
//
// Renseigne cette URL une fois ta fonction Vercel déployée, ex :
//   'https://ton-projet.vercel.app/api/dds'
// Laisse vide ('') pour désactiver et repasser directement en local (comportement d'origine).
const DD_SERVER_URL = 'https://api-gen-beta.vercel.app/api/dds';

const DD_SERVER_CHUNK_SIZE = 10;    // donnes par requête HTTP
const DD_SERVER_MAX_CONCURRENT = 4; // requêtes HTTP simultanées
let ddServerFailed = false;
const ddServerRequests = new Set();
const DD_SERVER_TIMEOUT_MS = 60000;
let ddIdleTimer = null;

// Une tâche est identifiée par son objet, et non uniquement par l'index réutilisable.
function isCurrentDDItem(item) {
    return !!item && item.generation === ddCurrentGenerationId &&
        ddItemGeneration.get(item.id) === item && generatedDeals[item.id] === item.deal;
}
function isValidDDTable(table) {
    return !!table && STRAIN_ORDER.every(s => table[s] &&
        DD_POSITIONS.every(p => Number.isInteger(table[s][p]) && table[s][p] >= 0 && table[s][p] <= 13));
}
function dispatchServer() {
    while (ddServerRequests.size < DD_SERVER_MAX_CONCURRENT && ddQueue.length > 0) {
        const chunk = ddQueue.splice(0, DD_SERVER_CHUNK_SIZE).filter(isCurrentDDItem);
        if (!chunk.length) continue;
        const controller = new AbortController();
        const request = { controller, chunk };
        ddServerRequests.add(request);
        sendServerChunk(request);
    }
}
async function sendServerChunk(request) {
    const { controller, chunk } = request;
    const timeout = setTimeout(() => controller.abort(), DD_SERVER_TIMEOUT_MS);
    try {
        const response = await fetch(DD_SERVER_URL, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({ items: chunk.map(c => ({ id: c.id, pbn: c.pbn })) })
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const data = await response.json();
        if (!ddServerRequests.has(request)) return;
        if (!Array.isArray(data.results)) throw new Error('Réponse DDS invalide');
        const byId = new Map(data.results.filter(r => r && typeof r === 'object').map(r => [r.id, r]));
        for (const item of chunk) {
            if (!isCurrentDDItem(item)) continue;
            const result = byId.get(item.id);
            if (!result || (!isValidDDTable(result.table) && !result.error)) {
                throw new Error('Résultat DDS absent ou invalide');
            }
            applyResult(item, result.table || null, result.error || null);
        }
    } catch (err) {
        if (!ddServerRequests.has(request)) return; // annulation explicite : aucun repli
        const remaining = chunk.filter(isCurrentDDItem);
        if (remaining.length) {
            ddServerFailed = true;
            notifyDDFallback('serveur indisponible : ' + String(err));
            ddQueue.unshift(...remaining);
        }
    } finally {
        clearTimeout(timeout);
        ddServerRequests.delete(request);
        dispatch();
    }
}

function enqueueDDItems(items, trackBatch) {
    if (!items.length) return;
    if (trackBatch) {
        ddBatchActive = true;
        ensureDDProgressElement();
        updateDDProgress();
    }
    for (const input of items) {
        if (ddInFlight.has(input.id)) continue;
        const item = { ...input, generation: ddCurrentGenerationId, deal: generatedDeals[input.id] };
        delete item.deal._ddError;
        ddInFlight.add(item.id);
        ddItemGeneration.set(item.id, item);
        ddQueue.push(item);
    }
    scheduleDealFilter(items.map(item => item.id));
    dispatch();
}

function releaseDDWorkers() {
    ddWorkerPool.forEach(w => w.terminate());
    ddWorkerPool = [];
    ddWorkerBusy = [];
}
function scheduleDDIdleRelease() {
    if (ddIdleTimer !== null) clearTimeout(ddIdleTimer);
    ddIdleTimer = null;
    if (!ddWorkerPool.length || ddQueue.length || ddWorkerBusy.some(Boolean)) return;
    ddIdleTimer = setTimeout(() => {
        ddIdleTimer = null;
        if (!ddQueue.length && !ddWorkerBusy.some(Boolean)) releaseDDWorkers();
    }, 20000);
}
function dispatch() {
    if (ddIdleTimer !== null) { clearTimeout(ddIdleTimer); ddIdleTimer = null; }
    if (!ddQueue.length) { scheduleDDIdleRelease(); return; }
    if (DD_SERVER_URL && !ddServerFailed) { dispatchServer(); return; }
    if (ddWorkerPoolFailed) { dispatchMainThread(); return; }
    const desired = Math.min(getMaxPoolSize(), Math.max(ddWorkerPool.length, ddQueue.length));
    try { ensureWorkerPool(desired); }
    catch (err) { handleWorkerFatal(-1, String(err)); return; }
    for (let i = 0; i < ddWorkerPool.length && ddQueue.length; i++) {
        if (ddWorkerBusy[i]) continue;
        const item = ddQueue.shift();
        if (!isCurrentDDItem(item)) { i--; continue; }
        ddWorkerBusy[i] = item;
        try { ddWorkerPool[i].postMessage({ type: 'solve', id: item.id, pbn: item.pbn }); }
        catch (err) { handleWorkerFatal(i, String(err)); return; }
    }
}
function handleWorkerMessage(workerIndex, msg) {
    if (!msg) return;
    if (msg.type === 'fatal') { handleWorkerFatal(workerIndex, msg.message); return; }
    const item = ddWorkerBusy[workerIndex];
    if (!item || msg.id !== item.id || !['result','error'].includes(msg.type)) return;
    ddWorkerBusy[workerIndex] = false;
    applyResult(item, msg.type === 'result' ? msg.table : null, msg.message);
    dispatch();
}
function handleWorkerFatal(workerIndex, message) {
    if (ddWorkerPoolFailed) return;
    ddWorkerPoolFailed = true;
    const retry = ddWorkerBusy.filter(isCurrentDDItem);
    releaseDDWorkers();
    ddQueue.unshift(...retry);
    notifyDDFallback(message || 'erreur Web Worker');
    dispatchMainThread();
}

const ddScheduleIdle = (typeof requestIdleCallback === 'function')
    ? (cb) => requestIdleCallback(cb, { timeout: 200 })
    : (cb) => setTimeout(() => cb({ timeRemaining: () => 0, didTimeout: true }), 0);
function dispatchMainThread() {
    if (ddMainThreadRunning) return;
    ddMainThreadRunning = true;
    ddScheduleIdle(stepMainThread);
}
function stepMainThread() {
    const start = Date.now();
    while (ddQueue.length && Date.now() - start < 32) {
        const item = ddQueue.shift();
        if (!isCurrentDDItem(item)) continue;
        try {
            const raw = Module.cwrap('generateDDTable', 'string', ['string'])(item.pbn);
            applyResult(item, JSON.parse(raw), null);
        } catch (err) { applyResult(item, null, String(err)); }
    }
    if (ddQueue.length) ddScheduleIdle(stepMainThread);
    else ddMainThreadRunning = false;
}

let ddFilterFrame = null;
const ddFilterDirty = new Set();
function scheduleDealFilter(indices) {
    const select = document.getElementById('dealSlamFilter');
    if (!select || select.value === 'all') return;
    for (const idx of indices) ddFilterDirty.add(idx);
    if (ddFilterFrame !== null) return;
    ddFilterFrame = requestAnimationFrame(() => {
        ddFilterFrame = null;
        const dirty = Array.from(ddFilterDirty);
        ddFilterDirty.clear();
        refreshFilterCards(dirty);
    });
}
function applyResult(item, table, errorMessage) {
    if (!isCurrentDDItem(item)) return;
    const id = item.id;
    ddInFlight.delete(id);
    ddItemGeneration.delete(id);
    if (!isValidDDTable(table)) table = null;
    if (ddBatchActive && ddBatchPending.delete(id)) {
        ddBatchDone++;
        if (!table) ddBatchFailed++;
    }
    if (table) {
        item.deal._ddTable = table;
        delete item.deal._ddError;
    } else {
        item.deal._ddError = true;
        console.warn('[double mort] erreur', id, errorMessage || 'table invalide');
    }
    setDDCellContent(id, ddCardContent(item.deal, id));
    if (ddBatchActive) updateDDProgress();
    scheduleDealFilter([id]);
}

function clearDDJobs() {
    ddCurrentGenerationId++;
    ddQueue = [];
    for (const request of ddServerRequests) request.controller.abort();
    ddServerRequests.clear();
    if (ddIdleTimer !== null) clearTimeout(ddIdleTimer);
    ddIdleTimer = null;
    releaseDDWorkers();
    ddInFlight.clear();
    ddItemGeneration.clear();
    ddBatchActive = false;
    ddBatchPending.clear();
    ddBatchTotal = 0;
    ddBatchDone = 0;
    ddBatchFailed = 0;
    setDDBatchButtonState(false);
}
function cancelDoubleDummyBatch() {
    const pending = Array.from(ddInFlight);
    clearDDJobs();
    for (const id of pending) {
        if (generatedDeals[id]) setDDCellContent(id, ddCardContent(generatedDeals[id], id));
    }
    const bar = document.getElementById('ddProgressBar');
    if (bar) {
        bar.textContent = '⏹ Calcul du double mort arrêté';
        bar.style.display = 'block';
        setTimeout(() => {
            if (bar.textContent.startsWith('⏹')) bar.style.display = 'none';
        }, 3000);
    }
    applyDealFilter();
}

// ===== API appelée depuis generator.js / index.html =====

// À appeler une fois par nouvelle génération de donnes (dans renderDeals), pour repartir
// sur une file propre et ignorer tout résultat en vol appartenant à l'ancien lot de donnes.
function resetDoubleDummyForNewGeneration() {
    clearDDJobs();
    const bar = document.getElementById('ddProgressBar');
    if (bar) bar.style.display = 'none';

    // Nouvelle génération : plus aucune donne n'a de _ddTable, le filtre par palier n'a
    // donc plus de sens tant que rien n'est recalculé. On le remet à "Toutes".
    const select = document.getElementById('dealSlamFilter');
    if (select) select.value = 'all';
    const countEl = document.getElementById('dealFilterCount');
    if (countEl) countEl.textContent = '';
}

// Calcule le double mort pour toutes les donnes générées (bouton global "🧮 Calculer le double mort")
// Calcule le double mort pour toutes les donnes générées qui n'ont pas encore de résultat
// (bouton global "🧮 Calculer le double mort"). Les donnes déjà calculées sont laissées telles quelles.
function computeDoubleDummyForAllDeals() {
    if (ddBatchActive || !generatedDeals || generatedDeals.length === 0) return;

    const items = generatedDeals
        .map((deal, idx) => ({ deal, idx }))
        .filter(({ deal }) => !deal._ddTable)
        .map(({ deal, idx }) => ({ id: idx, pbn: dealToPBNString(deal) }));

    if (items.length === 0) return;

    // Total et "déjà fait" comptent TOUTES les donnes, pas seulement celles qu'on relance :
    // si un calcul précédent a été arrêté à 3/10, relancer affiche "3/10" (puis avance vers
    // 10/10) plutôt qu'un trompeur "0/7" qui ferait perdre la trace des 3 déjà calculées.
    ddBatchTotal = generatedDeals.length;
    ddBatchDone = generatedDeals.length - items.length;
    ddBatchFailed = 0;
    ddBatchPending.clear();
    items.forEach(item => ddBatchPending.add(item.id));

    items.forEach(item => setDDCellContent(item.id, ddLoadingHTML('Calcul du double mort...')));
    enqueueDDItems(items, true);
}

// Calcule le double mort pour une seule donne (bouton "🧮 Calculer" sur une carte).
// Ne relance rien si le résultat est déjà disponible.
function computeDoubleDummyForDeal(idx) {
    if (!generatedDeals || !generatedDeals[idx]) return;
    if (generatedDeals[idx]._ddTable || ddInFlight.has(idx)) return;

    setDDCellContent(idx, ddLoadingHTML('Calcul...'));
    enqueueDDItems([{ id: idx, pbn: dealToPBNString(generatedDeals[idx]) }], false);
}

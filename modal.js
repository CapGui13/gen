// modal.js - Gestion des modales et presets de contraintes
//
// ===== SYSTÈME DE CONTRAINTES =====
// Deux types de contraintes affichées dans des modales :
// 1. MAIN (position + HCP) : une main spécifique (N, E, S, W) ou une LIGNE (NS, EW).
//    Chaque contrainte = sélection position + plage HCP (min/max ou discrète).
// 2. DISTRIBUTION : pattern de longueurs de couleurs (regex-like : 5332, 54xx, 6+, etc.).
//    Supports présets groupés (Régulières, Bicolores, Unicolore, etc.) pour accès rapide.
//
// ===== ARCHITECTURE =====
// - constraints[] (global dans generator.js) : stocke {id, type, position, hcp, ...} pour chaque contrainte
// - Chaque contrainte a un ID unique (timestamp) pour édition/suppression
// - pendingOrTarget : state temporaire pendant l'édition d'une contrainte
// - Sauvegarde dans index.html : div#constraintsList (rendu dynamique)
//
// ===== MODALES PRINCIPALES =====
// 1. handConstraintsModal : HCP min/max (curseurs), operator (AND/OR pour plusieurs plages)
// 2. distributionPresetModal : groupes de checkboxes (Régulières, Bicolores, Unicolore, etc.)
//    avec légende "D'autres combinaisons..." rappelant les notations avancées (M5m4, etc.)
//
// ===== PRESETS DE DISTRIBUTION =====
// DISTRIBUTION_PRESET_GROUPS : 4 groupes definis :
//  - Régulières : 4333, 4432, 5332, 4441
//  - Bicolores : 54xx, 5422, 5431
//  - Unicolore : 6, 6+, 7, 7+, 8, 8+
//  - Bicolores excentrés : 54+, 55xx, 64xx, 65xx, 66xx
//  - Courte : 1 (singleton), 0 (chicane)
// Présets coechés se convertissent en string de pattern (ex: "54xx 5422 5431") ajoutée au champ dist.
//
// ===== NOTATION DES DISTRIBUTIONS =====
// Support avancé pour notations précises (input manuel) :
//  - 54xx, 55xx, 64xx : bicolores (tout 4 cartes dans mineure possible)
//  - 54+, 55+, 64+ : bicolores avec seuil (au moins)
//  - 5+, 6+, 7+ : unicolore (nombre min de cartes dans une couleur)
//  - 6, 7, 8 : unicolore exact (exactement N cartes dans une couleur)
//  - 1, 0 : courte (singleton / chicane)
//  - M5m4, M6m4, M5m5 : majeure/mineure spécifiée (M=majeure, m=mineure)
//  - M5x4, M5x5, M6x4, M6x5 : majeure + une autre couleur quelconque (l'autre majeure ou une
//    mineure), la couleur du "x" n'étant pas restreinte
// Validation : validateDistributionString() rejette patterns invalides.
//
// ===== DÉPENDANCES =====
// - generator.js : constraints[], checkAllConstraints(), renderConstraints()
// - index.html : div#constraintsList, modales HTML (handConstraintsModal, distributionPresetModal)
// - styles.css : thèmes pour modales (.modal-content, .modal-header, etc.)

function openHandConstraintsModal() {
    const modal = document.getElementById('handConstraintsModal');
    if (modal) {
        // Si on arrive ici "à froid" (clic direct sur "+ Contraintes de main", pas via Modifier
        // ni via "+OU" qui préparent déjà pendingEditBackup/pendingOrTarget), on précharge les
        // contraintes déjà actives dans le scénario courant pour éditer en place plutôt que
        // d'empiler des doublons potentiellement contradictoires sur une même position.
        if (!pendingOrTarget && !pendingEditBackup) {
            loadHandConstraintsGroupIntoForm(activeGroupId);
        }
        modal.style.display = 'block';
        const focusPos = (pendingOrTarget && pendingOrTarget.type === 'hand') ? pendingOrTarget.position.toLowerCase() : 'n';
        const firstField = document.getElementById(`modal-${focusPos}-hcp`);
        if (firstField) firstField.focus();
    } else {
        console.error('Modal des contraintes de main non trouvée');
        alert('Erreur : Les modales ne sont pas encore chargées. Veuillez réessayer dans un instant.');
    }
}

// Ferme la modal sans rien défaire (utilisé après une sauvegarde réussie)
function closeHandConstraintsModal() {
    document.getElementById('handConstraintsModal').style.display = 'none';
}

// Ferme la modal en annulant : si on était en train d'ajouter une variante OU non encore sauvegardée,
// on annule aussi la conversion AND->OR faite sur la contrainte d'origine
function cancelHandConstraintsModal() {
    if (pendingEditBackup && pendingEditBackup.type === 'hand') {
        // On restaure toutes les contraintes qu'on était en train de modifier, non sauvegardées
        constraints.push(...pendingEditBackup.constraints);
        pendingEditBackup = null;
        renderConstraints();
    } else if (pendingOrTarget && pendingOrTarget.type === 'hand') {
        const original = constraints.find(c => c.id === pendingOrTarget.convertedFromAndId);
        if (original && original.operator === 'OR') {
            original.operator = 'AND';
            renderConstraints();
        }
    }
    pendingOrTarget = null;
    closeHandConstraintsModal();
}

function openLineConstraintsModal() {
    const modal = document.getElementById('lineConstraintsModal');
    if (modal) {
        // Même logique que pour openHandConstraintsModal : préchargement à froid pour éditer
        // en place plutôt que dupliquer.
        if (!pendingOrTarget && !pendingEditBackup) {
            loadLineConstraintsGroupIntoForm(activeGroupId);
        }
        modal.style.display = 'block';
        const focusLine = (pendingOrTarget && pendingOrTarget.type === 'line') ? pendingOrTarget.line.toLowerCase() : 'ns';
        const firstField = document.getElementById(`line-${focusLine}-hcp`);
        if (firstField) firstField.focus();
    } else {
        console.error('Modal des contraintes de ligne non trouvée');
        alert('Erreur : Les modales ne sont pas encore chargées. Veuillez réessayer dans un instant.');
    }
}

// Ferme la modal sans rien défaire (utilisé après une sauvegarde réussie)
function closeLineConstraintsModal() {
    document.getElementById('lineConstraintsModal').style.display = 'none';
}

// Ferme la modal en annulant : même logique que cancelHandConstraintsModal, pour les lignes
function cancelLineConstraintsModal() {
    if (pendingEditBackup && pendingEditBackup.type === 'line') {
        // On restaure toutes les contraintes qu'on était en train de modifier, non sauvegardées
        constraints.push(...pendingEditBackup.constraints);
        pendingEditBackup = null;
        renderConstraints();
    } else if (pendingOrTarget && pendingOrTarget.type === 'line') {
        const original = constraints.find(c => c.id === pendingOrTarget.convertedFromAndId);
        if (original && original.operator === 'OR') {
            original.operator = 'AND';
            renderConstraints();
        }
    }
    pendingOrTarget = null;
    closeLineConstraintsModal();
}

function openBiddingSequenceModal() {
    const modal = document.getElementById('biddingSequenceModal');
    if (modal) {
        modal.style.display = 'block';
        populateSefSequencesList();
        const firstField = document.getElementById('biddingSequenceText');
        if (firstField) firstField.focus();
    } else {
        console.error('Modal de séquence d\'enchères non trouvée');
        alert('Erreur : Les modales ne sont pas encore chargées. Veuillez réessayer dans un instant.');
    }
}

// Convertit une clé normalisée ("1P-2P-4P") vers le format de saisie attendu ("1P 2P / 4P")
function sefKeyToDisplayFormat(key) {
    const parts = key.split('-');
    if (parts.length <= 1) return key;
    return parts.slice(0, -1).join(' ') + ' / ' + parts[parts.length - 1];
}

// Remplit la datalist d'autocomplete avec les séquences connues de la base SEF
function populateSefSequencesList() {
    const datalist = document.getElementById('sefSequencesList');
    if (!datalist || typeof SEF_SEQUENCES === 'undefined') return;
    
    datalist.innerHTML = Object.keys(SEF_SEQUENCES)
        .map(key => `<option value="${sefKeyToDisplayFormat(key)}"></option>`)
        .join('');
}

function closeBiddingSequenceModal() {
    document.getElementById('biddingSequenceModal').style.display = 'none';
}

function updateBiddingForm() {
    const seqType = document.querySelector('input[name="seqType"]:checked');
    if (seqType) {
        const opponentSection = document.getElementById('opponentConstraints');
        if (opponentSection) {
            opponentSection.style.display = seqType.value === '4' ? 'block' : 'none';
        }
    }
}

// Parse une plage simple : "12-14", "12 14", "12+", "15-", "12"
// Valide qu'une chaîne de contrainte numérique (Points, longueur de couleur, fit, delta K&R...)
// est dans un format reconnu, AVANT sauvegarde. Sans ça, une saisie incomplète ou mal formée
// (ex: "12 OU" sans deuxième membre, ou "12 15 18" avec un membre en trop) est silencieusement
// traitée comme "aucune contrainte" par parseRange (ou pire, mal interprétée), sans aucun
// avertissement pour l'utilisateur — même défaut que celui déjà corrigé pour les distributions.
// allowNegative : autorise un signe "-" devant un nombre (utilisé uniquement pour le delta K&R,
// qui peut légitimement être négatif). Une plage négative jointe par un tiret (ex: "-5-2") n'est
// volontairement pas acceptée : le parseur la confondrait avec une simple plage "5-2" à cause du
// tiret, donc on préfère demander une syntaxe non ambiguë (espace, valeur seule, ou "+").
function validateRangeString(value, allowNegative = false, maxValue = allowNegative ? 20 : 40) {
    if (!value || !value.trim()) return { valid: true };

    const segments = value.split(/\s+OU\s+/i).map(s => s.trim());
    if (segments.some(s => s === '')) {
        return { valid: false, reason: `"${value.trim()}" est incomplet (un "OU" sans valeur d'un côté ou de l'autre)` };
    }

    const num = allowNegative ? '-?\\d+' : '\\d+';
    const patterns = [
        new RegExp(`^${num}$`),                  // valeur unique : "12" (ou "-3")
        new RegExp(`^${num}\\+$`),               // minimum : "12+" (ou "-3+")
        new RegExp(`^\\d+-$`),                   // maximum : "12-" (jamais négatif : "jusqu'à -3" n'a pas de sens ici)
        new RegExp(`^\\d+\\s*-\\s*\\d+$`),       // plage par tiret : "12-14" (non-négatif uniquement, cf. note ci-dessus)
        new RegExp(`^${num}\\s+${num}$`)         // plage par espace : "12 14" (ou "-3 5")
    ];

    for (const seg of segments) {
        if (patterns.some(p => p.test(seg))) {
            const range = parseRange(seg, maxValue);
            if (!Number.isFinite(range.min) || !Number.isFinite(range.max) ||
                range.min < (allowNegative ? -20 : 0) || range.max > maxValue || range.min > range.max) {
                return { valid: false, reason: '"' + seg + '" : plage inversée ou hors limites' };
            }
            continue;
        }
        if (allowNegative && /^-\d+\s*-\s*-?\d+$/.test(seg)) {
            return { valid: false, reason: `"${seg}" : plage négative par tiret non supportée — utilisez un espace (ex: "-3 5"), une valeur seule ou un "+"` };
        }
        return { valid: false, reason: `"${seg}" n'est pas reconnu` };
    }

    return { valid: true };
}

function parseRange(value, defaultMax) {
    if (!value || value.trim() === '') {
        return { min: 0, max: defaultMax };
    }
    
    value = value.trim();
    
    if (value.endsWith('-')) {
        const max = parseInt(value.slice(0, -1));
        return { min: 0, max: isNaN(max) ? defaultMax : max };
    }
    
    if (value.endsWith('+')) {
        const min = parseInt(value.slice(0, -1));
        return { min: isNaN(min) ? 0 : min, max: defaultMax };
    }
    
    // Les plages séparées par un espace gardent le signe des valeurs négatives.
    const interval = value.match(/^(-?\d+)\s+(-?\d+)$/) || value.match(/^(\d+)\s*-\s*(\d+)$/);
    if (interval) return { min: Number(interval[1]), max: Number(interval[2]) };
    if (/^-?\d+$/.test(value)) return { min: Number(value), max: Number(value) };

    return { min: 0, max: defaultMax };
}

// Quand défini, limite la prochaine sauvegarde de modal à une seule position/ligne,
// forcée en operator 'OR' (utilisé par le bouton "🔀 OU" sur une contrainte existante)
let pendingOrTarget = null;

// Quand on édite une contrainte existante (editHandConstraint/editLineConstraint), elle est retirée
// du tableau en attendant la sauvegarde. Si l'utilisateur annule, on la restaure via cette variable
// plutôt que de la perdre définitivement.
let pendingEditBackup = null;

// ===== GESTION DES BLOCS DE CONTRAINTES (scénarios alternatifs) =====
//
// activeGroupId (générator.js) détermine dans quel bloc atterrissent les prochaines contraintes
// créées via les modales. Les fonctions ci-dessous gèrent la création/suppression/bascule ET↔OU
// des blocs, et le rendu des onglets au-dessus de la liste de contraintes.

// ===== MODALE DE CONFIRMATION GÉNÉRIQUE =====
//
// Remplace les popups confirm() natives du navigateur (grises, non stylées, incohérentes avec
// le reste de l'interface) par une modale cohérente avec le design de l'appli. Retourne une
// Promise<boolean> : `if (await showConfirmDialog('...')) { ... }`.
let _confirmDialogResolve = null;

function showConfirmDialog(message, okLabel = 'Confirmer') {
    return new Promise(resolve => {
        _confirmDialogResolve = resolve;
        document.getElementById('confirmDialogMessage').textContent = message;
        const okBtn = document.getElementById('confirmDialogOkBtn');
        if (okBtn) okBtn.textContent = okLabel;
        document.getElementById('confirmDialogModal').style.display = 'flex';
    });
}

function resolveConfirmDialog(result) {
    document.getElementById('confirmDialogModal').style.display = 'none';
    if (_confirmDialogResolve) {
        _confirmDialogResolve(result);
        _confirmDialogResolve = null;
    }
}

function newGroupId() {
    return 'g' + Date.now() + '-' + Math.floor(Math.random() * 10000);
}

// Crée un nouveau bloc (scénario alternatif), l'active, et bascule dessus : les prochaines
// contraintes ajoutées via "+ Contraintes de main" etc. y atterriront. Par défaut en OU,
// puisque le but même d'un nouveau bloc est d'exprimer une alternative au(x) précédent(s)
// (pour un simple ET, ajouter la contrainte dans le bloc déjà actif suffit).
function createConstraintGroup(operator = 'OR') {
    const id = newGroupId();
    constraintGroups.push({ id, operator });
    activeGroupId = id;
    renderConstraints();
}

function setActiveGroup(id) {
    if (!constraintGroups.find(g => g.id === id)) return;
    activeGroupId = id;
    renderConstraints();
}

// Le premier scénario n'a pas d'opérateur affiché (rien avant lui à combiner) : rien à régler.
function setGroupOperator(id, operator) {
    if (id === defaultGroupId()) return;
    const g = constraintGroups.find(x => x.id === id);
    if (!g || g.operator === operator) return;
    g.operator = operator;
    renderConstraints();
}

// Déplace un scénario d'un cran (direction : -1 = vers la gauche/avant, +1 = vers la droite/après).
// Comme l'évaluation se lit en chaîne de gauche à droite (voir checkAllConstraints), réordonner
// change concrètement la logique ET/OU — c'est le but, mais ça mérite d'être su : le scénario qui
// se retrouve en première position perd son opérateur affiché (plus rien avant lui à combiner).
function moveConstraintGroup(id, direction) {
    const idx = constraintGroups.findIndex(g => g.id === id);
    if (idx === -1) return;
    const newIdx = idx + direction;
    if (newIdx < 0 || newIdx >= constraintGroups.length) return;
    const tmp = constraintGroups[idx];
    constraintGroups[idx] = constraintGroups[newIdx];
    constraintGroups[newIdx] = tmp;
    renderConstraints();
}

// Supprime un bloc et ses contraintes (avec confirmation stylée s'il n'est pas vide). Le premier
// scénario ne peut pas être supprimé : il reste toujours au moins un scénario "de base".
async function deleteConstraintGroup(id) {
    if (id === defaultGroupId() || constraintGroups.length <= 1) return;
    const idx = constraintGroups.findIndex(g => g.id === id);
    if (idx === -1) return;

    const dgid = defaultGroupId();
    const groupConstraints = constraints.filter(c => (c.groupId || dgid) === id);
    if (groupConstraints.length > 0) {
        const confirmed = await showConfirmDialog(
            `Ce scénario contient ${groupConstraints.length} contrainte(s). Les supprimer avec le scénario ?`,
            'Supprimer'
        );
        if (!confirmed) return;
    }

    constraints = constraints.filter(c => (c.groupId || dgid) !== id);
    constraintGroups.splice(idx, 1);
    if (activeGroupId === id) activeGroupId = defaultGroupId();
    renderConstraints();
}

// Affiche les onglets de scénarios au-dessus de la liste de contraintes. Reste discret (ne
// s'affiche pas du tout) tant qu'il n'y a qu'un unique scénario vide : la notion de "scénarios"
// n'a d'intérêt que dès qu'on en a au moins deux, ou que le premier contient déjà quelque chose.
function renderConstraintGroupTabs() {
    const el = document.getElementById('constraintGroupTabs');
    if (!el) return;

    if (constraintGroups.length <= 1 && constraints.length === 0) {
        el.innerHTML = '';
        return;
    }

    const dgid = defaultGroupId();
    const lastIdx = constraintGroups.length - 1;

    const chips = constraintGroups.map((g, idx) => {
        const count = constraints.filter(c => (c.groupId || dgid) === g.id).length;
        const isActive = g.id === activeGroupId;

        // Switch ET/OU à deux états visibles (plus explicite qu'une pastille à un seul état
        // qu'il fallait deviner cliquable).
        const opSwitch = idx === 0 ? '' : `
            <div class="group-op-switch" onclick="event.stopPropagation();">
                <span class="group-op-option ${g.operator === 'AND' ? 'selected' : ''}" onclick="setGroupOperator('${g.id}', 'AND')">ET</span>
                <span class="group-op-option ${g.operator === 'OR' ? 'selected' : ''}" onclick="setGroupOperator('${g.id}', 'OR')">OU</span>
            </div>`;

        const moveLeftBtn = idx > 0 ? `
            <span class="group-move" onclick="event.stopPropagation(); moveConstraintGroup('${g.id}', -1)" title="Déplacer avant">◀</span>` : '';
        const moveRightBtn = idx < lastIdx ? `
            <span class="group-move" onclick="event.stopPropagation(); moveConstraintGroup('${g.id}', 1)" title="Déplacer après">▶</span>` : '';
        const delBtn = constraintGroups.length > 1 && idx !== 0 ? `
            <span class="group-delete" onclick="event.stopPropagation(); deleteConstraintGroup('${g.id}')" title="Supprimer ce scénario">✕</span>` : '';

        return `
            <div class="constraint-group-chip ${isActive ? 'active' : ''}" onclick="setActiveGroup('${g.id}')">
                ${opSwitch}
                <span>Scénario ${idx + 1}${count > 0 ? ` (${count})` : ''}</span>
                <span class="group-move-pair">${moveLeftBtn}${moveRightBtn}</span>
                ${delBtn}
            </div>
        `;
    }).join('');

    el.innerHTML = `
        <div class="constraint-group-tabs-row">
            ${chips}
            <button type="button" class="btn btn-secondary constraint-group-add" onclick="createConstraintGroup('OR')">+ Scénario alternatif (OU)</button>
        </div>
        <div class="constraint-group-hint">Les contraintes ajoutées via les boutons ci-dessus rejoignent le scénario actif (surligné). Cliquez un scénario pour l'activer ; ◀▶ pour le réordonner (l'ordre compte : ET/OU se lit de gauche à droite).</div>
    `;
}

// Parse une contrainte avec support du "OU" pour des plages disjointes
// Ex: "12-14 OU 18+" => { ranges: [{min:12,max:14}, {min:18,max:defaultMax}] }
function parseConstraintRanges(value, defaultMax) {
    if (!value || value.trim() === '') {
        return { min: 0, max: defaultMax };
    }
    
    const segments = value.split(/\s+OU\s+/i).map(s => s.trim()).filter(s => s !== '');
    
    if (segments.length <= 1) {
        return parseRange(value, defaultMax);
    }
    
    return { ranges: segments.map(seg => parseRange(seg, defaultMax)) };
}

function parseConstraintValue(value) {
    return parseConstraintRanges(value, 13);
}

function parseConstraintValueHCP(value) {
    return parseConstraintRanges(value, 40);
}

// Delta K&R - HCP : contrairement aux autres champs, une valeur vide signifie "pas de
// contrainte du tout" (et non "0 à max"), donc on renvoie null plutôt que le range par défaut.
// Le delta pouvant être négatif, "3+" (>= 3) et "-3+" (>= -3) sont tous deux valides ; une
// vraie plage négative des deux côtés (ex: "-5--2") n'est pas supportée par le parseur générique.
function parseConstraintValueKRDelta(value) {
    if (!value || !value.trim()) return null;
    return parseConstraintRanges(value, 20);
}

function saveHandConstraints() {
    const allPositions = ['n', 'e', 's', 'w'];
    const positionNames = { 'n': 'N', 'e': 'E', 's': 'S', 'w': 'W' };
    
    // Si on ajoute une variante OU pour une position précise, on ne traite que celle-ci
    const isAddingOrVariant = pendingOrTarget && pendingOrTarget.type === 'hand';
    const positions = isAddingOrVariant ? [pendingOrTarget.position.toLowerCase()] : allPositions;

    // Si on est en train de réenregistrer des contraintes retirées pour édition (via "Modifier"
    // ou via le préchargement à froid du bouton "+"), on garde une référence par position vers
    // la contrainte d'origine : ça permet de reporter des métadonnées qui n'ont pas de champ
    // dans ce formulaire (ex: l'étiquette "Séquence ... - Ouvreur" créée par le générateur de
    // séquences) au lieu de les perdre silencieusement à la sauvegarde.
    const originalByPosition = {};
    if (pendingEditBackup && pendingEditBackup.type === 'hand') {
        for (const sc of pendingEditBackup.constraints) {
            originalByPosition[sc.position] = sc;
        }
    }
    
    // Valider la syntaxe des distributions avant toute création de contrainte
    const invalidByPos = [];
    for (const pos of positions) {
        const dist = document.getElementById(`modal-${pos}-dist`).value;
        const { valid, invalidTokens } = validateDistributionString(dist);
        if (!valid) invalidByPos.push(`${positionNames[pos]} : ${invalidTokens.join(', ')}`);
    }
    if (invalidByPos.length > 0) {
        alert(`⚠️ Distribution non reconnue :\n\n${invalidByPos.join('\n')}\n\nFormats acceptés : 5431, 55xx, 6+, 54+, M5, M5+, M44, M54+, M5m4, ...`);
        return;
    }

    // Valider la syntaxe des champs numériques (Points, delta K&R, longueurs de couleur) avant
    // toute création de contrainte — même logique que pour les distributions ci-dessus.
    const rangeFieldsToCheck = positions.flatMap(pos => [
        { id: `modal-${pos}-hcp`, label: `${positionNames[pos]} (Points)`, allowNegative: false },
        { id: `modal-${pos}-krdelta`, label: `${positionNames[pos]} (Delta K&R)`, allowNegative: true },
        { id: `modal-${pos}-spades`, label: `${positionNames[pos]} (♠)`, allowNegative: false },
        { id: `modal-${pos}-hearts`, label: `${positionNames[pos]} (♥)`, allowNegative: false },
        { id: `modal-${pos}-diamonds`, label: `${positionNames[pos]} (♦)`, allowNegative: false },
        { id: `modal-${pos}-clubs`, label: `${positionNames[pos]} (♣)`, allowNegative: false }
    ]);
    const rangeErrors = collectRangeErrors(rangeFieldsToCheck);
    if (rangeErrors.length > 0) {
        alert(`⚠️ Valeur non reconnue :\n\n${rangeErrors.join('\n')}\n\nFormats acceptés : 12, 12-14, 12+, 15-, 12 OU 18+, ...`);
        return;
    }

    for (const pos of positions) {
        const pointType = document.querySelector(`input[name="hand-${pos}-pointType"]:checked`)?.value || 'hcp';
        const spades = document.getElementById(`modal-${pos}-spades`).value;
        const hearts = document.getElementById(`modal-${pos}-hearts`).value;
        const diamonds = document.getElementById(`modal-${pos}-diamonds`).value;
        const clubs = document.getElementById(`modal-${pos}-clubs`).value;
        const hcp = document.getElementById(`modal-${pos}-hcp`).value;
        const krdelta = document.getElementById(`modal-${pos}-krdelta`).value;
        const dist = document.getElementById(`modal-${pos}-dist`).value;
        
        const original = originalByPosition[positionNames[pos]];
        // Préserver les restrictions non représentées dans le formulaire (p. ex.
        // les exclusions de formes et les comparaisons de longueurs).
        if (spades || hearts || diamonds || clubs || hcp || krdelta || dist || original?.excludeDistributions || original?.suitComparison) {
            const constraint = {
                ...(original || {}),
                id: original?.id ?? (Date.now() + Math.random()),
                type: 'hand',
                position: positionNames[pos],
                operator: isAddingOrVariant ? 'OR' : 'AND',
                groupId: activeGroupId,
                pointType: pointType,
                hcp: parseConstraintValueHCP(hcp),
                krDelta: parseConstraintValueKRDelta(krdelta),
                suits: {
                    SPADES: parseConstraintValue(spades),
                    HEARTS: parseConstraintValue(hearts),
                    DIAMONDS: parseConstraintValue(diamonds),
                    CLUBS: parseConstraintValue(clubs)
                },
                distributions: dist.trim()
            };
            constraints.push(constraint);
        } else if (isAddingOrVariant) {
            alert('Veuillez remplir au moins un champ pour créer la variante OU.');
            return;
        }
    }
    
    renderConstraints();
    closeHandConstraintsModal();
    
    for (const pos of positions) {
        document.getElementById(`modal-${pos}-spades`).value = '';
        document.getElementById(`modal-${pos}-hearts`).value = '';
        document.getElementById(`modal-${pos}-diamonds`).value = '';
        document.getElementById(`modal-${pos}-clubs`).value = '';
        document.getElementById(`modal-${pos}-hcp`).value = '';
        document.getElementById(`modal-${pos}-krdelta`).value = '';
        document.getElementById(`modal-${pos}-dist`).value = '';
        const hcpRadio = document.querySelector(`input[name="hand-${pos}-pointType"][value="hcp"]`);
        if (hcpRadio) hcpRadio.checked = true;
    }
    
    pendingOrTarget = null;
    pendingEditBackup = null;
}

// Quand "Pas de fit majeur" est coché, les champs de fit manuels à Pique/Cœur
// n'ont plus de sens (la contrainte impose déjà max 7 cartes dans chacune) :
// on les vide et on les désactive pour éviter toute contradiction.
function toggleNoMajorFit(line) {
    const checked = document.getElementById(`line-${line}-no-major-fit`).checked;
    const spadesInput = document.getElementById(`line-${line}-spades-fit`);
    const heartsInput = document.getElementById(`line-${line}-hearts-fit`);
    [spadesInput, heartsInput].forEach(input => {
        input.disabled = checked;
        if (checked) input.value = '';
    });
}

function saveLineConstraints() {
    const allLines = ['ns', 'ew'];
    const lineNames = { 'ns': 'NS', 'ew': 'EW' };
    
    const isAddingOrVariant = pendingOrTarget && pendingOrTarget.type === 'line';
    const lines = isAddingOrVariant ? [pendingOrTarget.line.toLowerCase()] : allLines;

    const originalByLine = {};
    if (pendingEditBackup?.type === 'line') {
        for (const original of pendingEditBackup.constraints) originalByLine[original.line] = original;
    }

    // Valider la syntaxe des champs numériques (Points, fits) avant toute création de contrainte
    const rangeFieldsToCheck = lines.flatMap(line => [
        { id: `line-${line}-hcp`, label: `${lineNames[line]} (Points)`, allowNegative: false },
        { id: `line-${line}-krdelta`, label: `${lineNames[line]} (Delta K&R)`, allowNegative: true },
        { id: `line-${line}-spades-fit`, label: `${lineNames[line]} (fit ♠)`, allowNegative: false },
        { id: `line-${line}-hearts-fit`, label: `${lineNames[line]} (fit ♥)`, allowNegative: false },
        { id: `line-${line}-diamonds-fit`, label: `${lineNames[line]} (fit ♦)`, allowNegative: false },
        { id: `line-${line}-clubs-fit`, label: `${lineNames[line]} (fit ♣)`, allowNegative: false },
        { id: `line-${line}-any-fit`, label: `${lineNames[line]} (fit n'importe quelle couleur)`, allowNegative: false }
    ]);
    const rangeErrors = collectRangeErrors(rangeFieldsToCheck);
    if (rangeErrors.length > 0) {
        alert(`⚠️ Valeur non reconnue :\n\n${rangeErrors.join('\n')}\n\nFormats acceptés : 12, 12-14, 12+, 15-, 12 OU 18+, ...`);
        return;
    }
    
    for (const line of lines) {
        const pointType = document.querySelector(`input[name="line-${line}-pointType"]:checked`)?.value || 'hcp';
        const hcp = document.getElementById(`line-${line}-hcp`).value;
        const krdelta = document.getElementById(`line-${line}-krdelta`).value;
        const spadesFit = document.getElementById(`line-${line}-spades-fit`).value;
        const heartsFit = document.getElementById(`line-${line}-hearts-fit`).value;
        const diamondsFit = document.getElementById(`line-${line}-diamonds-fit`).value;
        const clubsFit = document.getElementById(`line-${line}-clubs-fit`).value;
        const anyFit = document.getElementById(`line-${line}-any-fit`).value;
        const noMajorFit = document.getElementById(`line-${line}-no-major-fit`).checked;
        
        if (hcp || krdelta || spadesFit || heartsFit || diamondsFit || clubsFit || anyFit || noMajorFit) {
            const original = originalByLine[lineNames[line]];
            const constraint = {
                ...(original || {}),
                id: original?.id ?? (Date.now() + Math.random()),
                type: 'line',
                line: lineNames[line],
                operator: isAddingOrVariant ? 'OR' : 'AND',
                groupId: activeGroupId,
                pointType: pointType,
                hcp: parseConstraintValueHCP(hcp),
                krDelta: parseConstraintValueKRDelta(krdelta),
                fits: {
                    SPADES: parseConstraintValue(spadesFit),
                    HEARTS: parseConstraintValue(heartsFit),
                    DIAMONDS: parseConstraintValue(diamondsFit),
                    CLUBS: parseConstraintValue(clubsFit),
                    ANY: parseConstraintValue(anyFit)
                },
                noMajorFit: noMajorFit
            };
            constraints.push(constraint);
        } else if (isAddingOrVariant) {
            alert('Veuillez remplir au moins un champ pour créer la variante OU.');
            return;
        }
    }
    
    renderConstraints();
    closeLineConstraintsModal();
    
    for (const line of lines) {
        document.getElementById(`line-${line}-hcp`).value = '';
        document.getElementById(`line-${line}-krdelta`).value = '';
        document.getElementById(`line-${line}-spades-fit`).value = '';
        document.getElementById(`line-${line}-hearts-fit`).value = '';
        document.getElementById(`line-${line}-diamonds-fit`).value = '';
        document.getElementById(`line-${line}-clubs-fit`).value = '';
        document.getElementById(`line-${line}-any-fit`).value = '';
        document.getElementById(`line-${line}-no-major-fit`).checked = false;
        toggleNoMajorFit(line);
        const hcpRadio = document.querySelector(`input[name="line-${line}-pointType"][value="hcp"]`);
        if (hcpRadio) hcpRadio.checked = true;
    }
    
    pendingOrTarget = null;
    pendingEditBackup = null;
}

function saveBiddingSequence() {
    const seqType = document.querySelector('input[name="seqType"]:checked').value;
    const openerSide = document.querySelector('input[name="openerSide"]:checked').value;
    const sequenceText = document.getElementById('biddingSequenceText').value.trim();
    
    if (!sequenceText) {
        alert('Veuillez saisir une séquence d\'enchères');
        return;
    }
    
    // Normaliser la séquence : enlever le "/" et remplacer les espaces par des tirets,
    // puis convertir les symboles ♠♥♦♣ en P/C/K/T
    let normalizedSequence = sequenceText.replace(/\s*\/\s*/g, '-').replace(/\s+/g, '-').trim();
    if (typeof normalizeSequence === 'function') {
        normalizedSequence = normalizeSequence(normalizedSequence);
    }
    
    const openerPos = openerSide === 'NS' ? 'N' : 'E';
    const responderPos = openerSide === 'NS' ? 'S' : 'W';
    const opp1Pos = openerSide === 'NS' ? 'E' : 'S';
    const opp2Pos = openerSide === 'NS' ? 'W' : 'N';
    
    // Vérifier si la séquence existe dans la base SEF
    let autoConstraints = null;
    if (typeof getSequenceConstraints === 'function') {
        autoConstraints = getSequenceConstraints(normalizedSequence);
        
        if (autoConstraints.found) {
            // Utiliser les contraintes automatiques de la base SEF
            if (autoConstraints.opener) {
                const openerConstraint = createConstraintFromSEF(
                    openerPos, 
                    autoConstraints.opener, 
                    normalizedSequence, 
                    'Ouvreur'
                );
                constraints.push(openerConstraint);
            }
            
            if (autoConstraints.responder) {
                const responderConstraint = createConstraintFromSEF(
                    responderPos, 
                    autoConstraints.responder, 
                    normalizedSequence, 
                    'Répondant'
                );
                constraints.push(responderConstraint);
            }
            
            // Afficher un message de confirmation
            alert(`✅ Séquence "${sequenceText}" reconnue !\n\nContraintes automatiques appliquées selon le SEF.`);
            renderConstraints();
            closeBiddingSequenceModal();
            resetBiddingForm();
            return;
        } else {
            // Séquence non reconnue, utiliser les contraintes manuelles
            alert(`⚠️ Séquence "${sequenceText}" non reconnue dans la base SEF.\n\nFormat normalisé recherché : "${normalizedSequence}"\n\nVous pouvez saisir les contraintes manuellement ci-dessous.`);
        }
    }
    
    // Mode manuel : utiliser les contraintes saisies par l'utilisateur
    
    // Valider la syntaxe des distributions avant toute création de contrainte
    const distFieldLabels = {
        bidOpenerDist: 'Ouvreur',
        bidResponderDist: 'Répondant',
        bidOpp1Dist: 'Adversaire 1',
        bidOpp2Dist: 'Adversaire 2'
    };
    const distFieldsToCheck = ['bidOpenerDist', 'bidResponderDist'];
    if (seqType === '4') {
        distFieldsToCheck.push('bidOpp1Dist', 'bidOpp2Dist');
    }
    const invalidByField = [];
    for (const fieldId of distFieldsToCheck) {
        const { valid, invalidTokens } = validateDistributionString(document.getElementById(fieldId).value);
        if (!valid) invalidByField.push(`${distFieldLabels[fieldId]} : ${invalidTokens.join(', ')}`);
    }
    if (invalidByField.length > 0) {
        alert(`⚠️ Distribution non reconnue :\n\n${invalidByField.join('\n')}\n\nFormats acceptés : 5431, 55xx, 6+, 54+, M5, M5+, M44, M54+, M5m4, ...`);
        return;
    }

    // Valider la syntaxe des champs numériques (Points, longueurs de couleur) avant toute
    // création de contrainte — même logique que pour les distributions ci-dessus.
    const roleLabels = {
        bidOpener: 'Ouvreur',
        bidResponder: 'Répondant',
        bidOpp1: 'Adversaire 1',
        bidOpp2: 'Adversaire 2'
    };
    const rolesToCheck = ['bidOpener', 'bidResponder'];
    if (seqType === '4') {
        rolesToCheck.push('bidOpp1', 'bidOpp2');
    }
    const rangeFieldsToCheck = rolesToCheck.flatMap(prefix => [
        { id: `${prefix}Hcp`, label: `${roleLabels[prefix]} (Points)`, allowNegative: false },
        { id: `${prefix}Spades`, label: `${roleLabels[prefix]} (♠)`, allowNegative: false },
        { id: `${prefix}Hearts`, label: `${roleLabels[prefix]} (♥)`, allowNegative: false },
        { id: `${prefix}Diamonds`, label: `${roleLabels[prefix]} (♦)`, allowNegative: false },
        { id: `${prefix}Clubs`, label: `${roleLabels[prefix]} (♣)`, allowNegative: false }
    ]);
    const rangeErrors = collectRangeErrors(rangeFieldsToCheck);
    if (rangeErrors.length > 0) {
        alert(`⚠️ Valeur non reconnue :\n\n${rangeErrors.join('\n')}\n\nFormats acceptés : 12, 12-14, 12+, 15-, 12 OU 18+, ...`);
        return;
    }
    
    const openerPointType = document.querySelector('input[name="bidOpenerPointType"]:checked')?.value || 'hl';
    const openerHcp = document.getElementById('bidOpenerHcp').value;
    const openerSpades = document.getElementById('bidOpenerSpades').value;
    const openerHearts = document.getElementById('bidOpenerHearts').value;
    const openerDiamonds = document.getElementById('bidOpenerDiamonds').value;
    const openerClubs = document.getElementById('bidOpenerClubs').value;
    const openerDist = document.getElementById('bidOpenerDist').value;
    
    if (openerHcp || openerSpades || openerHearts || openerDiamonds || openerClubs || openerDist) {
        const constraint = {
            id: Date.now() + Math.random(),
            type: 'hand',
            position: openerPos,
            operator: 'AND',
            groupId: activeGroupId,
            pointType: openerPointType,
            hcp: parseConstraintValueHCP(openerHcp),
            suits: {
                SPADES: parseConstraintValue(openerSpades),
                HEARTS: parseConstraintValue(openerHearts),
                DIAMONDS: parseConstraintValue(openerDiamonds),
                CLUBS: parseConstraintValue(openerClubs)
            },
            distributions: openerDist,
            biddingSequence: normalizedSequence,
            biddingRole: 'Ouvreur'
        };
        constraints.push(constraint);
    }
    
    const responderPointType = document.querySelector('input[name="bidResponderPointType"]:checked')?.value || 'hld';
    const responderHcp = document.getElementById('bidResponderHcp').value;
    const responderSpades = document.getElementById('bidResponderSpades').value;
    const responderHearts = document.getElementById('bidResponderHearts').value;
    const responderDiamonds = document.getElementById('bidResponderDiamonds').value;
    const responderClubs = document.getElementById('bidResponderClubs').value;
    const responderDist = document.getElementById('bidResponderDist').value;
    
    if (responderHcp || responderSpades || responderHearts || responderDiamonds || responderClubs || responderDist) {
        const constraint = {
            id: Date.now() + Math.random(),
            type: 'hand',
            position: responderPos,
            operator: 'AND',
            groupId: activeGroupId,
            pointType: responderPointType,
            hcp: parseConstraintValueHCP(responderHcp),
            suits: {
                SPADES: parseConstraintValue(responderSpades),
                HEARTS: parseConstraintValue(responderHearts),
                DIAMONDS: parseConstraintValue(responderDiamonds),
                CLUBS: parseConstraintValue(responderClubs)
            },
            distributions: responderDist,
            biddingSequence: normalizedSequence,
            biddingRole: 'Répondant'
        };
        constraints.push(constraint);
    }
    
    if (seqType === '4') {
        const opp1PointType = document.querySelector('input[name="bidOpp1PointType"]:checked')?.value || 'hl';
        const opp1Hcp = document.getElementById('bidOpp1Hcp').value;
        const opp1Spades = document.getElementById('bidOpp1Spades').value;
        const opp1Hearts = document.getElementById('bidOpp1Hearts').value;
        const opp1Diamonds = document.getElementById('bidOpp1Diamonds').value;
        const opp1Clubs = document.getElementById('bidOpp1Clubs').value;
        const opp1Dist = document.getElementById('bidOpp1Dist').value;
        
        if (opp1Hcp || opp1Spades || opp1Hearts || opp1Diamonds || opp1Clubs || opp1Dist) {
            const constraint = {
                id: Date.now() + Math.random(),
                type: 'hand',
                position: opp1Pos,
                operator: 'AND',
                groupId: activeGroupId,
                pointType: opp1PointType,
                hcp: parseConstraintValueHCP(opp1Hcp),
                suits: {
                    SPADES: parseConstraintValue(opp1Spades),
                    HEARTS: parseConstraintValue(opp1Hearts),
                    DIAMONDS: parseConstraintValue(opp1Diamonds),
                    CLUBS: parseConstraintValue(opp1Clubs)
                },
                distributions: opp1Dist,
                biddingSequence: normalizedSequence,
                biddingRole: 'Adversaire 1'
            };
            constraints.push(constraint);
        }
        
        const opp2PointType = document.querySelector('input[name="bidOpp2PointType"]:checked')?.value || 'hl';
        const opp2Hcp = document.getElementById('bidOpp2Hcp').value;
        const opp2Spades = document.getElementById('bidOpp2Spades').value;
        const opp2Hearts = document.getElementById('bidOpp2Hearts').value;
        const opp2Diamonds = document.getElementById('bidOpp2Diamonds').value;
        const opp2Clubs = document.getElementById('bidOpp2Clubs').value;
        const opp2Dist = document.getElementById('bidOpp2Dist').value;
        
        if (opp2Hcp || opp2Spades || opp2Hearts || opp2Diamonds || opp2Clubs || opp2Dist) {
            const constraint = {
                id: Date.now() + Math.random(),
                type: 'hand',
                position: opp2Pos,
                operator: 'AND',
                groupId: activeGroupId,
                pointType: opp2PointType,
                hcp: parseConstraintValueHCP(opp2Hcp),
                suits: {
                    SPADES: parseConstraintValue(opp2Spades),
                    HEARTS: parseConstraintValue(opp2Hearts),
                    DIAMONDS: parseConstraintValue(opp2Diamonds),
                    CLUBS: parseConstraintValue(opp2Clubs)
                },
                distributions: opp2Dist,
                biddingSequence: normalizedSequence,
                biddingRole: 'Adversaire 2'
            };
            constraints.push(constraint);
        }
    }
    
    renderConstraints();
    closeBiddingSequenceModal();
    resetBiddingForm();
}

// Fonction pour créer une contrainte à partir des données SEF
function createConstraintFromSEF(position, sefData, sequenceText, role) {
    const constraint = {
        id: Date.now() + Math.random(),
        type: 'hand',
        position: position,
        operator: 'AND',
        groupId: activeGroupId,
        biddingSequence: sequenceText,
        biddingRole: role,
        suits: {
            SPADES: { min: 0, max: 13 },
            HEARTS: { min: 0, max: 13 },
            DIAMONDS: { min: 0, max: 13 },
            CLUBS: { min: 0, max: 13 }
        }
    };
    
    // Support des contraintes OR
    if (sefData.OR) {
        constraint.OR = sefData.OR;
        return constraint;
    }

    // Déterminer le type de points (HCP, HL, ou HLD)
    if (sefData.hcp) {
        constraint.pointType = 'hcp';
        constraint.hcp = { min: sefData.hcp[0], max: sefData.hcp[1] };
    } else if (sefData.hl) {
        constraint.pointType = 'hl';
        constraint.hcp = { min: sefData.hl[0], max: sefData.hl[1] };
    } else if (sefData.hld) {
        constraint.pointType = 'hld';
        constraint.hcp = { min: sefData.hld[0], max: sefData.hld[1] };
    } else {
        constraint.pointType = 'hcp';
        constraint.hcp = { min: 0, max: 40 };
    }
    
    // Ajouter les contraintes de couleurs
    if (sefData.spades) {
        constraint.suits.SPADES = { min: sefData.spades[0], max: sefData.spades[1] };
    }
    if (sefData.hearts) {
        constraint.suits.HEARTS = { min: sefData.hearts[0], max: sefData.hearts[1] };
    }
    if (sefData.diamonds) {
        constraint.suits.DIAMONDS = { min: sefData.diamonds[0], max: sefData.diamonds[1] };
    }
    if (sefData.clubs) {
        constraint.suits.CLUBS = { min: sefData.clubs[0], max: sefData.clubs[1] };
    }
    
    // Ajouter la distribution
    constraint.distributions = sefData.distribution || '';
    
    // Ajouter les distributions exclues
    if (sefData.excludeDistributions) {
        constraint.excludeDistributions = sefData.excludeDistributions;
    }

    // Ajouter les comparaisons relatives entre couleurs
    if (sefData.suitComparison) {
        constraint.suitComparison = sefData.suitComparison;
    }
    
    return constraint;
}

// Fonction pour réinitialiser le formulaire d'enchères
function resetBiddingForm() {
    document.getElementById('biddingSequenceText').value = '';
    document.getElementById('bidOpenerHcp').value = '';
    document.getElementById('bidOpenerSpades').value = '';
    document.getElementById('bidOpenerHearts').value = '';
    document.getElementById('bidOpenerDiamonds').value = '';
    document.getElementById('bidOpenerClubs').value = '';
    document.getElementById('bidOpenerDist').value = '';
    document.getElementById('bidResponderHcp').value = '';
    document.getElementById('bidResponderSpades').value = '';
    document.getElementById('bidResponderHearts').value = '';
    document.getElementById('bidResponderDiamonds').value = '';
    document.getElementById('bidResponderClubs').value = '';
    document.getElementById('bidResponderDist').value = '';
    document.getElementById('bidOpp1Hcp').value = '';
    document.getElementById('bidOpp1Spades').value = '';
    document.getElementById('bidOpp1Hearts').value = '';
    document.getElementById('bidOpp1Diamonds').value = '';
    document.getElementById('bidOpp1Clubs').value = '';
    document.getElementById('bidOpp1Dist').value = '';
    document.getElementById('bidOpp2Hcp').value = '';
    document.getElementById('bidOpp2Spades').value = '';
    document.getElementById('bidOpp2Hearts').value = '';
    document.getElementById('bidOpp2Diamonds').value = '';
    document.getElementById('bidOpp2Clubs').value = '';
    document.getElementById('bidOpp2Dist').value = '';
}

// (L'ancienne fermeture au clic sur le fond via window.addEventListener('click', ...) a été retirée :
// elle se déclenchait aussi lors d'une sélection de texte qui dépasse le cadre de la modale.
// Voir setupOverlayCloseOnClickOutside / initOverlayCloseHandlers plus bas.)

window.addEventListener('keydown', function(event) {
    if (event.key !== 'Escape') return;
    
    const confirmModal = document.getElementById('confirmDialogModal');
    const relationModal = document.getElementById('relationConstraintsModal');
    const distPreset = document.getElementById('distributionPresetModal');
    const hcpPreset = document.getElementById('hcpPresetModal');
    if (confirmModal && confirmModal.style.display === 'flex') { resolveConfirmDialog(false); return; }
    if (distPreset && distPreset.style.display === 'block') { closeDistributionPresetModal(); return; }
    if (hcpPreset && hcpPreset.style.display === 'block') { closeHcpPresetModal(); return; }
    if (relationModal && relationModal.style.display === 'block') { closeRelationConstraintsModal(); return; }
    const handModal = document.getElementById('handConstraintsModal');
    const lineModal = document.getElementById('lineConstraintsModal');
    const biddingModal = document.getElementById('biddingSequenceModal');
    const statsModal = document.getElementById('statsModal');
    
    if (handModal && handModal.style.display === 'block') {
        cancelHandConstraintsModal();
    } else if (lineModal && lineModal.style.display === 'block') {
        cancelLineConstraintsModal();
    } else if (biddingModal && biddingModal.style.display === 'block') {
        closeBiddingSequenceModal();
    } else if (statsModal && statsModal.style.display === 'block') {
        closeStatsModal();
    }
});

function removeConstraint(id) {
    constraints = constraints.filter(c => c.id !== id);
    renderConstraints();
}

// Démarre l'ajout d'une variante OU pour une contrainte de main existante :
// ouvre la modal vide, ciblée sur la même position, sans toucher à la contrainte d'origine
// (sauf à la convertir en OR si elle était encore en AND, pour que l'alternative soit réelle)
function addOrVariantHand(id) {
    const c = constraints.find(x => x.id === id);
    if (!c || c.type !== 'hand') return;
    
    const convertedFromAndId = c.operator !== 'OR' ? c.id : null;
    c.operator = 'OR';
    activeGroupId = c.groupId || defaultGroupId();
    pendingOrTarget = { type: 'hand', position: c.position, convertedFromAndId };
    clearHandConstraintForm();
    renderConstraints();
    openHandConstraintsModal();
}

// Démarre l'ajout d'une variante OU pour une contrainte de ligne existante
function addOrVariantLine(id) {
    const c = constraints.find(x => x.id === id);
    if (!c || c.type !== 'line') return;
    
    const convertedFromAndId = c.operator !== 'OR' ? c.id : null;
    c.operator = 'OR';
    activeGroupId = c.groupId || defaultGroupId();
    pendingOrTarget = { type: 'line', line: c.line, convertedFromAndId };
    clearLineConstraintForm();
    renderConstraints();
    openLineConstraintsModal();
}

// Exporte les contraintes actuelles dans un fichier JSON téléchargeable.
// Format { constraints, constraintGroups } : conserve les scénarios (blocs) à l'export/import.
// Compatible en LECTURE avec l'ancien format (simple tableau plat de contraintes, sans blocs) —
// voir importConstraintsPreset.
function exportConstraintsPreset() {
    if (constraints.length === 0) {
        alert('Aucune contrainte à exporter.');
        return;
    }
    
    const payload = { constraints, constraintGroups };
    const json = JSON.stringify(payload, null, 2);
    downloadBlob(json, 'application/json', 'presets-bridge.json');
}

// Importe un fichier JSON de contraintes, en remplaçant les contraintes actuelles (avec confirmation)
function validateImportedPreset(items, groups) {
    const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
    const safeGroup = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(id);
    const groupIds = new Set();
    if (!groups.length) return 'Aucun scénario valide.';
    for (const g of groups) {
        if (!object(g) || !safeGroup(g.id) || groupIds.has(g.id) || !['AND','OR'].includes(g.operator)) return 'Scénario invalide ou dupliqué.';
        groupIds.add(g.id);
    }
    const singleRange = (v, min, max) => object(v) && Number.isFinite(v.min) && Number.isFinite(v.max) &&
        v.min >= min && v.max <= max && v.min <= v.max;
    const range = (v, min, max) => object(v) && (Object.prototype.hasOwnProperty.call(v,'ranges')
        ? Array.isArray(v.ranges) && v.ranges.length > 0 && v.ranges.every(r => singleRange(r,min,max))
        : singleRange(v,min,max));
    const suitNames = ['SPADES','HEARTS','DIAMONDS','CLUBS'];
    const validSuitRanges = (v, keys, legacyLine=false) => object(v) && Object.entries(v).every(([k,r]) => keys.includes(k) &&
        (range(r,0,13) || (legacyLine && object(r) && !Object.prototype.hasOwnProperty.call(r,'ranges') && r.min === 0 && r.max === 26)));
    const validString = v => v === undefined || typeof v === 'string';
    const distribution = v => v === undefined || (typeof v === 'string' && validateDistributionString(v).valid);
    const comparison = v => v === undefined || (Array.isArray(v) ? v : [v]).every(x =>
        typeof x === 'string' && /^(spades|hearts|diamonds|clubs)\s*(>=|>|<=|<|==)\s*(spades|hearts|diamonds|clubs)$/.test(x));
    const branchValid = o => object(o) && ['hcp','hl','hld','spades','hearts','diamonds','clubs'].every(k => o[k] === undefined ||
        (Array.isArray(o[k]) && o[k].length === 2 && singleRange({min:o[k][0],max:o[k][1]},0,['hcp','hl','hld'].includes(k)?40:13))) &&
        distribution(o.distribution) && validString(o.excludeDistributions) && comparison(o.suitComparison) &&
        (o.pointType === undefined || ['hcp','hl','hld'].includes(o.pointType));
    const itemIds = new Set();
    for (let i=0; i<items.length; i++) {
        const c = items[i];
        const fail = 'Contrainte ' + (i+1) + ' invalide.';
        if (!object(c) || !Number.isFinite(c.id) || itemIds.has(c.id)) return fail;
        itemIds.add(c.id);
        if (c.groupId != null && !groupIds.has(c.groupId)) return 'Contrainte ' + (i+1) + ' : scénario inexistant.';
        if (c.operator != null && !['AND','OR'].includes(c.operator)) return fail;
        if (c.type === 'relation') { if (!validRelationConstraint(c)) return fail; continue; }
        if (c.type === 'line') {
            if (!['NS','EW'].includes(c.line) || (c.pointType && !['hcp','hl'].includes(c.pointType)) ||
                (c.hcp != null && !range(c.hcp,0,40)) || (c.fits != null && !validSuitRanges(c.fits,[...suitNames,'ANY'],true)) ||
                (c.noMajorFit != null && typeof c.noMajorFit !== 'boolean')) return fail;
        } else if (c.type === 'hand' || c.type === undefined) {
            if (!['N','E','S','W'].includes(c.position) || (c.pointType && !['hcp','hl','hld'].includes(c.pointType)) ||
                !validSuitRanges(c.suits,suitNames) || !suitNames.every(k=>Object.prototype.hasOwnProperty.call(c.suits,k)) ||
                !distribution(c.distributions) || !validString(c.excludeDistributions) || !comparison(c.suitComparison) ||
                !validString(c.biddingSequence) || !validString(c.biddingRole)) return fail;
            if (c.OR !== undefined) {
                if (!Array.isArray(c.OR) || !c.OR.length || !c.OR.every(branchValid)) return fail;
            } else if (!range(c.hcp,0,40)) return fail;
        } else return fail;
        if (c.krDelta != null && !range(c.krDelta,-20,20)) return fail;
    }
    return '';
}
function importConstraintsPreset(event) {
    const file = event.target.files[0];
    if (!file) return;
    
    const reader = new FileReader();
    reader.onload = async function(e) {
        let imported;
        try {
            imported = JSON.parse(e.target.result);
        } catch (err) {
            alert('Erreur : le fichier n\'est pas un JSON valide.');
            event.target.value = '';
            return;
        }
        
        let importedConstraints;
        let importedGroups;

        if (Array.isArray(imported)) {
            // Ancien format : simple tableau plat de contraintes (sans notion de scénarios).
            // Toutes rejoignent un unique scénario par défaut — comportement identique à avant
            // l'introduction des scénarios alternatifs.
            importedConstraints = imported;
            importedGroups = [{ id: newGroupId(), operator: 'AND' }];
        } else if (imported && Array.isArray(imported.constraints)) {
            // Nouveau format : { constraints, constraintGroups }
            importedConstraints = imported.constraints;
            importedGroups = Array.isArray(imported.constraintGroups) && imported.constraintGroups.length > 0
                ? imported.constraintGroups
                : [{ id: newGroupId(), operator: 'AND' }];
        } else {
            alert('Erreur : le fichier ne contient pas une liste de contraintes valide.');
            event.target.value = '';
            return;
        }
        
        const validationError = validateImportedPreset(importedConstraints, importedGroups);
        if (validationError) {
            alert('Import refusé : ' + validationError);
            event.target.value = '';
            return;
        }

        if (constraints.length > 0) {
            const confirmed = await showConfirmDialog(
                `Vous avez ${constraints.length} contrainte(s) en cours. ` +
                `L'import va les remplacer entièrement par les ${importedConstraints.length} contrainte(s) du fichier. Continuer ?`,
                'Remplacer'
            );
            if (!confirmed) {
                event.target.value = '';
                return;
            }
        }
        
        // Les contraintes sans groupId (venant de l'ancien format, ou d'un export antérieur
        // à cette fonctionnalité) rejoignent le premier scénario importé.
        const firstImportedGroupId = importedGroups[0].id;
        importedConstraints.forEach(c => {
            if (!c.groupId) c.groupId = firstImportedGroupId;
            if (!c.type) c.type = 'hand';
            if (c.type === 'line' && c.fits) {
                for (const r of Object.values(c.fits)) if (!r.ranges && r.min === 0 && r.max === 26) r.max = 13;
            }
        });

        constraints = importedConstraints;
        constraintGroups = importedGroups;
        activeGroupId = firstImportedGroupId;
        renderConstraints();
        event.target.value = '';
    };
    reader.onerror = () => { alert('Impossible de lire le fichier.'); event.target.value = ''; };
    reader.readAsText(file);
}

// Reconvertit un objet range ({min,max} ou {ranges:[...]}) en texte éditable pour un champ
function rangeToInputText(range, defaultMax) {
    if (!range) return '';
    
    const single = (r, inAlternatives = false) => {
        if (r.min === 0 && r.max === defaultMax) return inAlternatives ? `0-${defaultMax}` : '';
        if (r.min === r.max) return `${r.min}`;
        if (r.min === 0) return `${r.max}-`;
        if (r.max === defaultMax) return `${r.min}+`;
        return r.min < 0 || r.max < 0 ? `${r.min} ${r.max}` : `${r.min}-${r.max}`;
    };
    
    if (range.ranges) {
        return range.ranges.map(r => single(r, true)).join(' OU ');
    }
    return single(range);
}

// Charge dans le formulaire les contraintes de main déjà actives pour le groupe donné, les
// retire de la liste (saveHandConstraints() les recréera à la sauvegarde), et permet donc
// d'éditer en place plutôt que d'empiler des doublons potentiellement contradictoires (ex:
// HCP 12-14 ET HCP 15+ sur la même position). Si explicitSiblings est fourni (cas d'édition
// d'une variante OU précise), on charge exactement cette liste au lieu de chercher par groupe.
// Renvoie true si des contraintes ont été trouvées et chargées, false si le formulaire reste vide.
function editableHandSiblings(candidates) {
    // Une seule contrainte simple par position peut être représentée.
    const simpleCandidates = candidates.filter(c => !Array.isArray(c.OR));
    return simpleCandidates.filter(c => simpleCandidates.filter(x => x.position === c.position).length === 1);
}
function clearConstraintInput(id) {
    const input = document.getElementById(id);
    input.value = '';
    input.classList.remove('input-error');
    document.getElementById(`${id}-error`)?.remove?.();
}
function clearHandConstraintForm() {
    // Éviter qu'une saisie annulée ne soit reprise dans une nouvelle alternative.
    ['n', 'e', 's', 'w'].forEach(pos => {
        for (const field of ['hcp', 'krdelta', 'spades', 'hearts', 'diamonds', 'clubs', 'dist']) {
            clearConstraintInput(`modal-${pos}-${field}`);
        }
        const hcpRadio = document.querySelector(`input[name="hand-${pos}-pointType"][value="hcp"]`);
        if (hcpRadio) hcpRadio.checked = true;
    });

}
function loadHandConstraintsGroupIntoForm(gid, explicitSiblings) {
    const candidates = explicitSiblings || constraints.filter(x => x.type === 'hand' && x.operator !== 'OR' && (x.groupId || defaultGroupId()) === gid);
    const siblings = editableHandSiblings(candidates);
    clearHandConstraintForm();
    if (siblings.length === 0) return false;

    siblings.forEach(sc => {
        const pos = sc.position.toLowerCase();
        document.getElementById(`modal-${pos}-hcp`).value = rangeToInputText(sc.hcp, 40);
        document.getElementById(`modal-${pos}-krdelta`).value = sc.krDelta ? rangeToInputText(sc.krDelta, 20) : '';
        document.getElementById(`modal-${pos}-spades`).value = rangeToInputText(sc.suits.SPADES, 13);
        document.getElementById(`modal-${pos}-hearts`).value = rangeToInputText(sc.suits.HEARTS, 13);
        document.getElementById(`modal-${pos}-diamonds`).value = rangeToInputText(sc.suits.DIAMONDS, 13);
        document.getElementById(`modal-${pos}-clubs`).value = rangeToInputText(sc.suits.CLUBS, 13);
        document.getElementById(`modal-${pos}-dist`).value = sc.distributions || '';

        const pointTypeRadio = document.querySelector(`input[name="hand-${pos}-pointType"][value="${sc.pointType}"]`);
        if (pointTypeRadio) pointTypeRadio.checked = true;
    });

    // On garde une copie de TOUTES les contraintes retirées pour pouvoir les restaurer si
    // l'utilisateur annule au lieu de sauvegarder
    pendingEditBackup = { type: 'hand', constraints: siblings };

    // Supprime les anciennes contraintes : saveHandConstraints() en recréera à leur place
    // (une par position encore renseignée dans le formulaire au moment de la sauvegarde)
    const idsToRemove = new Set(siblings.map(sc => sc.id));
    constraints = constraints.filter(x => !idsToRemove.has(x.id));
    renderConstraints();
    return true;
}

// Préremplit la modal de contrainte de main pour édition. Pour une contrainte "de base" (pas
// une variante OU), on réédite TOUTES les positions du même bloc en une fois — c'est comme ça
// qu'elles ont été créées à l'origine (un seul passage dans "Contraintes de main" remplissant
// N et S ensemble par ex.), donc "Modifier" doit rouvrir la même vue d'ensemble plutôt que de
// forcer une main à la fois. Les variantes OU restent éditées seules (elles sont scopées à une
// position précise par nature).
function editHandConstraint(id) {
    const c = constraints.find(x => x.id === id);
    if (!c || c.type !== 'hand') return;

    const isOrVariant = c.operator === 'OR';
    const gid = c.groupId || defaultGroupId();

    const candidates = isOrVariant ? [c] : constraints.filter(x => x.type === 'hand' && x.operator !== 'OR' && (x.groupId || defaultGroupId()) === gid);
    if (!editableHandSiblings(candidates).includes(c)) {
        alert('Cette contrainte ne peut pas être modifiée dans le formulaire simple. Elle est conservée.');
        return;
    }
    // Si la contrainte d'origine était une variante OU, on préserve ce statut pour la ressauvegarde
    pendingOrTarget = isOrVariant ? { type: 'hand', position: c.position } : null;

    // La contrainte réédite doit se resauvegarder dans son bloc d'origine, pas dans le bloc
    // actuellement actif si l'utilisateur a changé d'onglet entre-temps.
    activeGroupId = gid;

    if (!loadHandConstraintsGroupIntoForm(gid, isOrVariant ? [c] : null)) {
        pendingOrTarget = null;
        alert('Ces contraintes ne peuvent pas être modifiées dans le formulaire simple. Elles sont conservées ; utilisez les boutons Supprimer ou Séquence d’enchères pour les remplacer explicitement.');
        return;
    }

    openHandConstraintsModal();
}

// Charge dans le formulaire les contraintes de ligne déjà actives pour le groupe donné, les
// retire de la liste (saveLineConstraints() les recréera à la sauvegarde), et permet donc
// d'éditer en place plutôt que d'empiler des doublons potentiellement contradictoires.
// Renvoie true si des contraintes ont été trouvées et chargées, false si le formulaire reste vide.
function editableLineSiblings(candidates) {
    const simpleCandidates = candidates.filter(c => !(c.noMajorFit &&
        (isRangeActive(c.fits?.SPADES, 13) || isRangeActive(c.fits?.HEARTS, 13))));
    return simpleCandidates.filter(c => simpleCandidates.filter(x => x.line === c.line).length === 1);
}
function clearLineConstraintForm() {
    ['ns', 'ew'].forEach(line => {
        for (const field of ['hcp', 'krdelta', 'spades-fit', 'hearts-fit', 'diamonds-fit', 'clubs-fit', 'any-fit']) {
            clearConstraintInput(`line-${line}-${field}`);
        }
        document.getElementById(`line-${line}-no-major-fit`).checked = false;
        toggleNoMajorFit(line);
        const hcpRadio = document.querySelector(`input[name="line-${line}-pointType"][value="hcp"]`);
        if (hcpRadio) hcpRadio.checked = true;
    });

}
function loadLineConstraintsGroupIntoForm(gid, explicitSiblings) {
    const candidates = explicitSiblings || constraints.filter(x => x.type === 'line' && x.operator !== 'OR' && (x.groupId || defaultGroupId()) === gid);
    const siblings = editableLineSiblings(candidates);
    clearLineConstraintForm();
    if (siblings.length === 0) return false;

    siblings.forEach(sc => {
        const line = sc.line.toLowerCase();
        document.getElementById(`line-${line}-hcp`).value = rangeToInputText(sc.hcp, 40);
        document.getElementById(`line-${line}-krdelta`).value = sc.krDelta ? rangeToInputText(sc.krDelta, 20) : '';
        document.getElementById(`line-${line}-spades-fit`).value = rangeToInputText(sc.fits?.SPADES, 13);
        document.getElementById(`line-${line}-hearts-fit`).value = rangeToInputText(sc.fits?.HEARTS, 13);
        document.getElementById(`line-${line}-diamonds-fit`).value = rangeToInputText(sc.fits?.DIAMONDS, 13);
        document.getElementById(`line-${line}-clubs-fit`).value = rangeToInputText(sc.fits?.CLUBS, 13);
        document.getElementById(`line-${line}-any-fit`).value = rangeToInputText(sc.fits?.ANY, 13);
        document.getElementById(`line-${line}-no-major-fit`).checked = !!sc.noMajorFit;
        toggleNoMajorFit(line);

        const pointTypeRadio = document.querySelector(`input[name="line-${line}-pointType"][value="${sc.pointType}"]`);
        if (pointTypeRadio) pointTypeRadio.checked = true;
    });

    pendingEditBackup = { type: 'line', constraints: siblings };
    const idsToRemove = new Set(siblings.map(sc => sc.id));
    constraints = constraints.filter(x => !idsToRemove.has(x.id));
    renderConstraints();
    return true;
}

// Préremplit la modal de contrainte de ligne pour édition. Même logique que editHandConstraint :
// réédite NS et EO ensemble si les deux existent dans le même bloc (hors variantes OU, éditées seules).
function editLineConstraint(id) {
    const c = constraints.find(x => x.id === id);
    if (!c || c.type !== 'line') return;

    const isOrVariant = c.operator === 'OR';
    const gid = c.groupId || defaultGroupId();

    const candidates = isOrVariant ? [c] : constraints.filter(x => x.type === 'line' && x.operator !== 'OR' && (x.groupId || defaultGroupId()) === gid);
    if (!editableLineSiblings(candidates).includes(c)) {
        alert('Cette contrainte ne peut pas être modifiée dans le formulaire simple. Elle est conservée.');
        return;
    }
    // Si la contrainte d'origine était une variante OU, on préserve ce statut pour la ressauvegarde
    pendingOrTarget = isOrVariant ? { type: 'line', line: c.line } : null;

    // La contrainte réédite doit se resauvegarder dans son bloc d'origine, pas dans le bloc
    // actuellement actif si l'utilisateur a changé d'onglet entre-temps.
    activeGroupId = gid;

    loadLineConstraintsGroupIntoForm(gid, isOrVariant ? [c] : null);

    openLineConstraintsModal();
}

// Formatte une plage (simple ou multiple "OU") pour l'affichage
function formatRangeValue(range, defaultMax) {
    if (range.ranges) {
        return range.ranges.map(r => formatRangeValue(r, defaultMax)).join(' ou ');
    }
    if (range.min === range.max) return `${range.min}`;
    if (range.min === 0) return `${range.max}-`;
    if (defaultMax !== undefined && range.max === defaultMax) return `${range.min}+`;
    return `${range.min}-${range.max}`;
}

// Indique si une plage représente une contrainte active (≠ "tout autorisé")
function isRangeActive(range, defaultMax) {
    if (!range) return false;
    if (range.ranges) return true;
    return range.min > 0 || range.max < defaultMax;
}


const relationConditions = {
    short: 'une courte (0 ou 1 carte)', void: 'une chicane', singleton: 'un singleton',
    doubleton: 'un doubleton', '3plus': 'au moins 3 cartes', '4plus': 'au moins 4 cartes',
    '5plus': 'au moins 5 cartes', ownShortest: 'une de ses couleurs les plus courtes',
    ownLongest: 'une de ses couleurs les plus longues'
};
const relationSelectors = {
    longest: 'la couleur la plus longue', shortest: 'la couleur la plus courte',
    majorLongest: 'la majeure la plus longue', minorLongest: 'la mineure la plus longue'
};
let editingRelationId = null;
let editingRelationGroup = null;

function relationText(c) {
    if (!validRelationConstraint(c)) return 'Contrainte relationnelle invalide';
    return 'possède ' + relationConditions[c.condition] + ' dans ' +
        relationSelectors[c.selector] + ' de ' + getPositionName(c.reference) +
        ' (ex æquo : ' + (c.ties === 'all' ? 'toutes les couleurs' : 'au moins une couleur') + ')';
}
function readRelationForm() {
    return {
        id: editingRelationId === null ? Date.now() + Math.random() : editingRelationId,
        type: 'relation', operator: 'AND', groupId: editingRelationGroup,
        position: document.getElementById('relation-position').value,
        condition: document.getElementById('relation-condition').value,
        selector: document.getElementById('relation-selector').value,
        reference: document.getElementById('relation-reference').value,
        ties: document.getElementById('relation-ties').value
    };
}
function previewRelationConstraint() {
    const c = readRelationForm();
    document.getElementById('relation-preview').textContent = validRelationConstraint(c)
        ? getPositionName(c.position) + ' ' + relationText(c)
        : 'Choisissez deux joueurs différents.';
}
function openRelationConstraintsModal(id = null) {
    const c = id === null ? null : constraints.find(x => x.type === 'relation' && x.id === id);
    if (id !== null && !c) return;
    editingRelationId = c ? c.id : null;
    editingRelationGroup = c ? (c.groupId || defaultGroupId()) : activeGroupId;
    const defaults = { position: 'E', condition: 'short', selector: 'longest', reference: 'N', ties: 'any' };
    for (const key of Object.keys(defaults)) {
        document.getElementById('relation-' + key).value = c ? c[key] : defaults[key];
    }
    previewRelationConstraint();
    document.getElementById('relationConstraintsModal').style.display = 'block';
    document.getElementById('relation-position').focus();
}
function closeRelationConstraintsModal() {
    document.getElementById('relationConstraintsModal').style.display = 'none';
    editingRelationId = null;
    editingRelationGroup = null;
}
function saveRelationConstraint() {
    const c = readRelationForm();
    if (!validRelationConstraint(c)) {
        alert('Choisissez deux joueurs différents et des paramètres valides.');
        return;
    }
    if (editingRelationId === null) {
        while (constraints.some(x => x.id === c.id)) c.id += 1;
        constraints.push(c);
    } else {
        const idx = constraints.findIndex(x => x.type === 'relation' && x.id === editingRelationId);
        if (idx === -1) return;
        constraints[idx] = c;
    }
    closeRelationConstraintsModal();
    renderConstraints();
}
function renderRelationItems(items) {
    return items.map(c => {
        if (!validRelationConstraint(c)) return '';
        return '<div class="constraint-item"><div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">' +
            '<div><span class="constraint-position">' + getPositionName(c.position) + '</span> ' +
            '<span class="constraint-details">' + relationText(c) + '</span></div>' +
            '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
            '<button class="btn btn-secondary" onclick="openRelationConstraintsModal(' + c.id + ')">✏️ Modifier</button>' +
            '<button class="btn btn-danger" onclick="removeConstraint(' + c.id + ')">✕ Supprimer</button></div></div></div>';
    }).join('');
}

function escapeConstraintText(value) {
    return String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}
function getConstraintText(c) { return escapeConstraintText(getRawConstraintText(c)); }
function getRawConstraintText(c) {
    if (c.type === 'relation') return relationText(c);
    if (c.type === 'line') {
        const pointTypeLabel = c.pointType === 'hl' ? 'HL' : 'HCP';
        let parts = [];
        
        if (c.hcp && isRangeActive(c.hcp, 40)) {
            parts.push(`${pointTypeLabel}: ${formatRangeValue(c.hcp, 40)}`);
        }

        if (c.krDelta) {
            parts.push(`Δ K&R: ${formatRangeValue(c.krDelta, 20)}`);
        }
        
        if (c.fits) {
            const fitParts = [];
            for (const [suit, range] of Object.entries(c.fits)) {
                if (!isRangeActive(range, 13)) continue;
                const label = suit === 'ANY' ? '🌈 (n\'importe quelle couleur)' : SUIT_SYMBOLS[suit];
                fitParts.push(`${label} fit ${formatRangeValue(range, 13)}`);
            }
            if (fitParts.length > 0) {
                parts.push(fitParts.join(', '));
            }
        }
        
        if (c.noMajorFit) {
            parts.push('Pas de fit majeur (♠/♥ ≤ 7)');
        }
        
        return parts.join(' • ');
    }
    
    // Contrainte OR : afficher un résumé
    if (c.OR && Array.isArray(c.OR)) {
        const seqPart = c.biddingSequence ? `Séquence "${c.biddingSequence}" - ${c.biddingRole} • ` : '';
        const branches = c.OR.map(branch => {
            const pts = branch.hcp ? `HCP ${branch.hcp[0]}-${branch.hcp[1]}`
                      : branch.hl  ? `HL ${branch.hl[0]}-${branch.hl[1]}`
                      : branch.hld ? `HLD ${branch.hld[0]}-${branch.hld[1]}`
                      : '';
            return pts;
        }).filter(Boolean);
        return `${seqPart}Conditions OU : [${branches.join('] ou [')}]`;
    }
    
    let parts = [];
    
    if (c.biddingSequence) {
        parts.push(`Séquence "${c.biddingSequence}" - ${c.biddingRole}`);
    }
    
    const pointTypeLabel = c.pointType === 'hcp' ? 'HCP' : (c.pointType === 'hl' ? 'HL' : 'HLD');
    
    if (isRangeActive(c.hcp, 40)) {
        parts.push(`${pointTypeLabel}: ${formatRangeValue(c.hcp, 40)}`);
    }

    if (c.krDelta) {
        parts.push(`Δ K&R: ${formatRangeValue(c.krDelta, 20)}`);
    }
    
    const suitParts = [];
    for (const [suit, range] of Object.entries(c.suits)) {
        if (isRangeActive(range, 13)) {
            suitParts.push(`${SUIT_SYMBOLS[suit]} ${formatRangeValue(range, 13)}`);
        }
    }
    if (suitParts.length > 0) {
        parts.push(suitParts.join(', '));
    }
    
    if (c.distributions) {
        parts.push(`Distribution: ${c.distributions}`);
    }
    
    return parts.length > 0 ? parts.join(' • ') : 'Aucune contrainte spécifique';
}

// Construit les lignes de résumé (tableau de chaînes HTML) pour un sous-ensemble de contraintes
// appartenant à UN SEUL bloc. Logique de regroupement OU par clé (position/ligne) inchangée par
// rapport à avant l'introduction des blocs.
function buildConstraintSummaryParts(items) {
    function posLabel(c) {
        if (c.type === 'line') return c.line === 'NS' ? 'Ligne NS' : 'Ligne EO';
        const names = { N:'Nord', E:'Est', S:'Sud', W:'Ouest' };
        return names[c.position] || c.position;
    }

    // Regrouper : groupes OR par clé, AND individuels
    const groups = {}; // key -> { label, items: [c], isOr }
    const order = [];

    items.forEach(c => {
        const key = c.operator === 'OR' ? `or:${groupKey(c)}` : `and:${c.id}`;
        if (!groups[key]) {
            groups[key] = { label: posLabel(c), items: [], isOr: c.operator === 'OR' };
            order.push(key);
        }
        groups[key].items.push(c);
    });

    return order.map(key => {
        const g = groups[key];
        if (!g.isOr) {
            const c = g.items[0];
            // Contrainte OR interne (structure SEF) : affichage simplifié
            if (c.OR && Array.isArray(c.OR)) {
                const branches = c.OR.map(branch => {
                    const pts = branch.hcp ? `HCP ${branch.hcp[0]}-${branch.hcp[1]}`
                              : branch.hl  ? `HL ${branch.hl[0]}-${branch.hl[1]}`
                              : branch.hld ? `HLD ${branch.hld[0]}-${branch.hld[1]}`
                              : '';
                    return pts;
                }).filter(Boolean);
                return `<strong>${g.label}</strong> : ${branches.join(' <em style="color:#e67e22">ou</em> ')}`;
            }
            const txt = getConstraintText(c);
            return `<strong>${g.label}</strong> : ${txt}`;
        } else {
            // Groupe OU : extraire juste les valeurs en évitant de répéter le préfixe (ex:
            // "HCP: 12 ou 18" au lieu de "HCP: 12 ou HCP: 18") quand toutes les variantes ne
            // diffèrent que par les points. Sinon, on liste le texte complet de chaque variante
            // via getConstraintText, qui gère aussi bien les contraintes de main (c.suits) que
            // de ligne (c.fits) — condition indispensable ici : les deux types de contraintes
            // peuvent se retrouver dans un groupe OU (ex: variante sur la Ligne Nord-Sud).
            const pointTypeLabel = g.items[0].pointType === 'hcp' ? 'HCP' : (g.items[0].pointType === 'hl' ? 'HL' : 'HLD');
            const hcpValues = g.items.map(c => {
                const hcpActive = isRangeActive(c.hcp, 40);
                return hcpActive ? formatRangeValue(c.hcp, 40) : null;
            }).filter(Boolean);

            const hasOtherCriteria = (c) => {
                const rangeFields = c.type === 'line' ? c.fits : c.suits;
                const hasRangeCriteria = Object.entries(rangeFields || {}).some(([, r]) => isRangeActive(r, 13));
                const hasExtra = c.type === 'line' ? !!c.noMajorFit : !!(c.distributions && c.distributions.trim());
                return hasRangeCriteria || hasExtra || !!c.krDelta;
            };

            // Si toutes les variantes ne diffèrent que par les points, condenser : "HCP: 12 ou 18"
            const allOnlyHcp = g.items.every(c => isRangeActive(c.hcp, 40) && !hasOtherCriteria(c));

            let summary;
            if (allOnlyHcp && hcpValues.length > 1) {
                summary = `${pointTypeLabel}: ${hcpValues.join(' <em style="color:#e67e22">ou</em> ')}`;
            } else {
                summary = g.items.map(c => getConstraintText(c)).join(' <em style="color:#e67e22">ou</em> ');
            }
            return `<strong>${g.label}</strong> : ${summary}`;
        }
    });
}

function buildConstraintSummary() {
    const el = document.getElementById('constraintSummary');
    if (!el) return;
    
    if (constraints.length === 0) {
        el.style.display = 'none';
        return;
    }

    const dgid = defaultGroupId();

    const bodyHtml = constraintGroups.map((group, idx) => {
        const items = constraints.filter(c => (c.groupId || dgid) === group.id);
        if (items.length === 0) return '';
        const opBadge = idx === 0 ? '' : `<span style="color:#e67e22; font-weight:bold; margin-right:6px;">${group.operator === 'OR' ? 'OU' : 'ET'} —</span>`;
        const parts = buildConstraintSummaryParts(items);
        return `
            <div style="margin-top: ${idx === 0 ? '0' : '8px'};">
                <div style="font-size: 12px; opacity: 0.8; margin-bottom: 2px;">${opBadge}Scénario ${idx + 1}</div>
                ${parts.map(p => `<div style="padding: 3px 0 3px 10px; border-bottom: 1px solid rgba(52,152,219,0.2);">${p}</div>`).join('')}
            </div>
        `;
    }).join('');

    el.style.display = 'block';
    el.innerHTML = `
        <div style="font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 8px; opacity: 0.7;">🔍 Résumé des contraintes</div>
        ${bodyHtml}
    `;
}

function groupKey(c) {
    return c.type === 'line' ? `line:${c.line}` : `hand:${c.position}`;
}

function positionLabel(c) {
    return c.type === 'line'
        ? `Ligne ${c.line === 'NS' ? 'Nord-Sud' : 'Est-Ouest'}`
        : getPositionName(c.position);
}

// Construit le HTML d'une liste de contraintes appartenant à UN SEUL bloc (déjà filtrées en
// amont par renderConstraints). Reprend la logique historique de regroupement visuel des
// variantes OU par position/ligne, inchangée — seule la portée (un bloc plutôt que la totalité)
// a changé.
function buildConstraintItemsHTML(items) {
    const relationItems = items.filter(c => c.type === 'relation');
    items = items.filter(c => c.type !== 'relation');
    const orGroups = {}; // groupKey -> [constraints]
    const orGroupOrder = []; // ordre d'apparition des groupes dans le tableau d'origine
    const andHandItems = []; // {c, originalIndex} - contraintes de main non-OU
    const andLineItems = []; // {c, originalIndex} - contraintes de ligne non-OU

    items.forEach((c, i) => {
        if (c.operator === 'OR') {
            const key = groupKey(c);
            if (!orGroups[key]) {
                orGroups[key] = [];
                orGroupOrder.push({ key, firstIndex: i });
            }
            orGroups[key].push(c);
        } else if (c.type === 'line') {
            andLineItems.push({ c, originalIndex: i });
        } else {
            andHandItems.push({ c, originalIndex: i });
        }
    });

    // Reconstruire l'ordre d'affichage : intercaler groupes OU et blocs ET selon leur position
    // relative dans le tableau d'origine. Les contraintes ET de main (resp. de ligne) sont
    // regroupées en UN SEUL bloc visuel avec un UNIQUE bouton "Modifier" : c'est fidèle à ce
    // que fait réellement editHandConstraint/editLineConstraint, qui recharge TOUJOURS toutes
    // les positions non-OU du même scénario ensemble, quel que soit le bouton "Modifier" cliqué
    // (elles étaient donc déjà un seul et même "objet éditable", même si créées en plusieurs
    // fois). Avoir un bouton par position laissait croire à tort qu'elles s'éditaient
    // indépendamment. "Supprimer" (et "OU" pour démarrer une alternative) restent en revanche
    // individuels par position, puisque ces actions-là s'appliquent bien à une seule contrainte.
    const renderItems = []; // {type:'andGroup', kind, items, firstIndex} ou {type:'orGroup', key, members, firstIndex}

    orGroupOrder.forEach(g => {
        renderItems.push({ type: 'orGroup', key: g.key, members: orGroups[g.key], firstIndex: g.firstIndex });
    });
    if (andHandItems.length > 0) {
        renderItems.push({ type: 'andGroup', kind: 'hand', items: andHandItems, firstIndex: Math.min(...andHandItems.map(x => x.originalIndex)) });
    }
    if (andLineItems.length > 0) {
        renderItems.push({ type: 'andGroup', kind: 'line', items: andLineItems, firstIndex: Math.min(...andLineItems.map(x => x.originalIndex)) });
    }

    // Ordre d'affichage : toujours les blocs FIXES (ET, sans alternative) en premier — lignes
    // avant mains —, puis les groupes ALTERNATIFS (OU) en dessous, quel que soit l'ordre dans
    // lequel les contraintes ont été saisies. On veut voir d'un coup d'œil "ce qui ne varie
    // jamais" avant "ce qui varie", plutôt qu'un ordre chronologique de saisie qui n'a pas de
    // sens fonctionnel. Au sein d'une même catégorie (ex: plusieurs groupes OU), on conserve
    // l'ordre relatif de saisie.
    const categoryRank = (item) => {
        if (item.type === 'andGroup') return item.kind === 'line' ? 0 : 1;
        return 2; // orGroup
    };
    renderItems.sort((a, b) => {
        const ra = categoryRank(a), rb = categoryRank(b);
        return ra !== rb ? ra - rb : a.firstIndex - b.firstIndex;
    });

    let html = '';

    renderItems.forEach(item => {
        if (item.type === 'andGroup') {
            const editFn = item.kind === 'line' ? 'editLineConstraint' : 'editHandConstraint';
            const orVariantFn = item.kind === 'line' ? 'addOrVariantLine' : 'addOrVariantHand';
            const multi = item.items.length > 1;
            const members = item.items.map(({ c }) => c);
            const firstId = (item.kind === 'hand' ? editableHandSiblings(members) : editableLineSiblings(members))[0]?.id;

            if (!multi) {
                // Un seul élément dans ce bloc : pas de raison d'avoir une ligne d'en-tête séparée
                // qui répète le même nom de position/ligne — tout tient sur UNE seule ligne
                // (nom + détails à gauche, tous les boutons à droite), sans duplication.
                const c = item.items[0].c;
                html += `
                    <div class="constraint-item">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;">
                            <div style="display:flex; align-items:baseline; gap:8px; flex-wrap:wrap;">
                                <span class="constraint-position" style="font-size: 16px;">${positionLabel(c)}</span>
                                <span class="constraint-details">${getConstraintText(c)}</span>
                            </div>
                            <div style="display:flex; gap:6px; flex-shrink:0;">
                                <button class="btn btn-secondary" onclick="${orVariantFn}(${c.id})">🔀 OU</button>
                                ${firstId === c.id ? `<button class="btn btn-secondary" onclick="${editFn}(${c.id})">✏️ Modifier</button>` : ''}
                                <button class="btn btn-danger" onclick="removeConstraint(${c.id})">✕ Supprimer</button>
                            </div>
                        </div>
                    </div>
                `;
                return;
            }

            // Pas de ligne d'en-tête séparée : le bouton "Modifier" partagé (qui édite tout le
            // bloc à la fois) se place directement sur la première ligne, à côté de ses propres
            // boutons OU/Supprimer — les lignes suivantes n'ont pas besoin de leur propre
            // "Modifier" puisque celui de la première ligne édite déjà tout le bloc.
            html += `
                <div class="constraint-item">
                    ${item.items.map(({ c }, idx) => `
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:10px; padding: 8px 0; ${idx > 0 ? 'border-top: 1px solid rgba(255,255,255,0.1);' : ''}">
                            <div style="display:flex; align-items:baseline; gap:8px; flex-wrap:wrap;">
                                <span style="font-weight:600;">${positionLabel(c)}</span>
                                <span class="constraint-details">${getConstraintText(c)}</span>
                            </div>
                            <div style="display:flex; gap:6px; flex-shrink:0;">
                                <button class="btn btn-secondary" onclick="${orVariantFn}(${c.id})">🔀 OU</button>
                                ${firstId === c.id ? `<button class="btn btn-secondary" onclick="${editFn}(${firstId})">✏️ Modifier</button>` : ''}
                                <button class="btn btn-danger" onclick="removeConstraint(${c.id})">✕ Supprimer</button>
                            </div>
                        </div>
                    `).join('')}
                </div>
            `;
        } else {
            // Groupe OU : un bloc englobant avec titre
            const members = item.members;
            const total = members.length;
            const label = positionLabel(members[0]);
            const editFn = members[0].type === 'line' ? 'editLineConstraint' : 'editHandConstraint';
            const orVariantFn = members[0].type === 'line' ? 'addOrVariantLine' : 'addOrVariantHand';

            html += `
                <div style="border: 2px solid #e67e22; border-radius: 10px; padding: 12px; margin-bottom: 10px; background: rgba(230,126,34,0.07);">
                    <div style="font-size: 13px; font-weight: bold; color: #e67e22; margin-bottom: 10px; letter-spacing: 0.5px;">
                        🔀 Groupe alternatif — ${label} (${total} variante${total > 1 ? 's' : ''})
                    </div>
            `;

            members.forEach((c, idx) => {
                html += `
                    <div class="constraint-item" style="border: 1px dashed #e67e22; margin-bottom: ${idx < total - 1 ? '0' : '0'};">
                        <div class="constraint-header">
                            <span class="constraint-position" style="font-size: 13px; font-weight: normal; color: #e67e22;">
                                Variante ${idx + 1}/${total}
                            </span>
                            <div>
                                <button class="btn btn-secondary" onclick="${orVariantFn}(${c.id})">🔀 OU</button>
                                ${(c.type === 'line' ? editableLineSiblings([c]) : editableHandSiblings([c])).length ? `<button class="btn btn-secondary" onclick="${editFn}(${c.id})">✏️ Modifier</button>` : ''}
                                <button class="btn btn-danger" onclick="removeConstraint(${c.id})">✕ Supprimer</button>
                            </div>
                        </div>
                        <div style="display:flex; align-items:baseline; gap:8px; flex-wrap:wrap;">
                            <span style="font-weight:600;">${label}</span>
                            <span class="constraint-details">${getConstraintText(c)}</span>
                        </div>
                    </div>
                    ${idx < total - 1 ? `<div style="text-align: center; font-weight: bold; color: #e67e22; padding: 4px 0;">— OU —</div>` : ''}
                `;
            });

            html += `</div>`;
        }
    });

    return html + renderRelationItems(relationItems);
}

// Affiche la liste de contraintes, groupée par scénario (constraintGroups). Chaque scénario est
// TOUJOURS entouré d'un cadre avec son propre en-tête (numéro + opérateur ET/OU par rapport aux
// scénarios précédents) — y compris s'il n'y en a qu'un seul, pour que le regroupement des
// contraintes qui se sauvegardent/s'éditent ensemble (ex. N+S créées dans la même session) soit
// visible d'un coup d'œil plutôt que de se révéler seulement au moment de cliquer "Modifier".
function renderConstraints() {
    const list = document.getElementById('constraintList');
    renderConstraintGroupTabs();

    if (constraints.length === 0 && constraintGroups.length <= 1) {
        list.innerHTML = '<div style="color: #7f8c8d; font-style: italic;">Aucune contrainte définie</div>';
        buildConstraintSummary();
        return;
    }

    const dgid = defaultGroupId();
    let html = '';

    constraintGroups.forEach((group, idx) => {
        const groupItems = constraints.filter(c => (c.groupId || dgid) === group.id);

        const opLabel = idx === 0 ? '' : `<span class="constraint-block-op constraint-block-op-${group.operator.toLowerCase()}">${group.operator === 'OR' ? 'OU' : 'ET'}</span>`;
        html += `
            <div class="constraint-block ${group.id === activeGroupId ? 'active' : ''}">
                <div class="constraint-block-header">
                    ${opLabel}
                    <span>Scénario ${idx + 1}</span>
                </div>
                ${groupItems.length > 0
                    ? buildConstraintItemsHTML(groupItems)
                    : `<div style="color:#7f8c8d; font-style:italic; padding: 4px 0;">Scénario vide — cliquez dessus dans les onglets ci-dessus puis utilisez les boutons "+ Contraintes..." pour le remplir.</div>`}
            </div>
        `;
    });

    list.innerHTML = html;
    buildConstraintSummary();
}

function getPositionName(pos) {
    const names = { 'N': 'Nord', 'E': 'Est', 'S': 'Sud', 'W': 'Ouest' };
    return names[pos];
}

// ========================================
// PRESETS DE DISTRIBUTION (bouton + sous-menu cochable)
// ========================================

// Groupes de presets affichés dans le sous-menu. "x" = joker (n'importe quelle longueur).
const DISTRIBUTION_PRESET_GROUPS = [
    {
        label: 'Régulières',
        items: [
            { pattern: '4333', label: '4-3-3-3' },
            { pattern: '4432', label: '4-4-3-2' },
            { pattern: '5332', label: '5-3-3-2' },
            { pattern: '4441', label: '4-4-4-1' }
        ]
    },
    {
        label: 'Bicolores',
        items: [
            { pattern: '54xx', label: '5-4' },
            { pattern: '5422', label: '5-4-2-2' },
            { pattern: '5431', label: '5-4-3-1' }
        ]
    },
    {
        label: 'Unicolore',
        items: [
            { pattern: '6', label: 'Exactement 6 cartes' },
            { pattern: '6+', label: 'Au moins 6 cartes' },
            { pattern: '7', label: 'Exactement 7 cartes' },
            { pattern: '7+', label: 'Au moins 7 cartes' },
            { pattern: '8', label: 'Exactement 8 cartes' },
            { pattern: '8+', label: 'Au moins 8 cartes' }
        ]
    },
    {
        label: 'Bicolores excentrés',
        items: [
            { pattern: '54+', label: '5-4 ou mieux' },
            { pattern: '55xx', label: '5-5' },
            { pattern: '64xx', label: '6-4' },
            { pattern: '65xx', label: '6-5' },
            { pattern: '66xx', label: '6-6' }
        ]
    },
    {
        label: 'Courte',
        items: [
            { pattern: '1', label: 'Singleton' },
            { pattern: '0', label: 'Chicane' }
        ]
    }
];

// Note affichée dans la modal pour rappeler que d'autres combinaisons précises
// (couleur majeure/mineure spécifiée) restent saisissables à la main, hors presets.
const DISTRIBUTION_PRESET_LEGEND = "D'autres combinaisons sont possibles en saisie manuelle : M5m4, M5m5, M6m4, M4m6, M6+, m7, M5x5, etc.";

// Champs de distribution sur lesquels attacher le bouton presets
const DISTRIBUTION_PRESET_FIELDS = [
    'modal-n-dist', 'modal-e-dist', 'modal-s-dist', 'modal-w-dist',
    'bidOpenerDist', 'bidResponderDist', 'bidOpp1Dist', 'bidOpp2Dist'
];

// Id du champ actuellement ciblé par la modal de presets (une seule modal partagée par tous les champs)
let distPresetTargetInputId = null;

function initDistributionPresets() {
    createDistributionPresetModal();
    DISTRIBUTION_PRESET_FIELDS.forEach(attachDistributionPresetButton);
}

// Affiche/masque un message d'erreur sous le champ si la valeur saisie n'est pas dans un format
// reconnu (Points, longueur de couleur, fit, delta K&R...) — même mécanisme que
// validateDistributionField ci-dessous, généralisé à tous les champs numériques de contrainte.
function maxForConstraintField(id, allowNegative) {
    if (allowNegative) return 20;
    return /(?:spades|hearts|diamonds|clubs|fit)/i.test(id) ? 13 : 40;
}
function validateRangeField(inputId, allowNegative = false) {
    const input = document.getElementById(inputId);
    if (!input) return true;

    const { valid, reason } = validateRangeString(input.value, allowNegative, maxForConstraintField(inputId, allowNegative));
    const container = input.closest('.dist-preset-wrapper') || input;
    let errorEl = document.getElementById(`${inputId}-error`);

    if (!valid) {
        input.classList.add('input-error');
        if (!errorEl) {
            errorEl = document.createElement('div');
            errorEl.id = `${inputId}-error`;
            errorEl.className = 'dist-error-msg';
            container.parentNode.insertBefore(errorEl, container.nextSibling);
        }
        errorEl.textContent = `⚠️ ${reason}`;
    } else {
        input.classList.remove('input-error');
        if (errorEl) errorEl.remove();
    }

    return valid;
}

// Liste de tous les champs numériques de contrainte (Points, couleurs, fits, delta K&R) sur
// lesquels attacher la validation en direct, avec leur indicateur allowNegative respectif.
const RANGE_VALIDATION_FIELDS = [
    // Contraintes de main
    ...['n', 'e', 's', 'w'].flatMap(pos => [
        { id: `modal-${pos}-hcp`, allowNegative: false },
        { id: `modal-${pos}-krdelta`, allowNegative: true },
        { id: `modal-${pos}-spades`, allowNegative: false },
        { id: `modal-${pos}-hearts`, allowNegative: false },
        { id: `modal-${pos}-diamonds`, allowNegative: false },
        { id: `modal-${pos}-clubs`, allowNegative: false }
    ]),
    // Contraintes de ligne
    ...['ns', 'ew'].flatMap(line => [
        { id: `line-${line}-hcp`, allowNegative: false },
        { id: `line-${line}-krdelta`, allowNegative: true },
        { id: `line-${line}-spades-fit`, allowNegative: false },
        { id: `line-${line}-hearts-fit`, allowNegative: false },
        { id: `line-${line}-diamonds-fit`, allowNegative: false },
        { id: `line-${line}-clubs-fit`, allowNegative: false },
        { id: `line-${line}-any-fit`, allowNegative: false }
    ]),
    // Séquence d'enchères
    ...['bidOpener', 'bidResponder', 'bidOpp1', 'bidOpp2'].flatMap(prefix => [
        { id: `${prefix}Hcp`, allowNegative: false },
        { id: `${prefix}Spades`, allowNegative: false },
        { id: `${prefix}Hearts`, allowNegative: false },
        { id: `${prefix}Diamonds`, allowNegative: false },
        { id: `${prefix}Clubs`, allowNegative: false }
    ])
];

function initRangeValidation() {
    RANGE_VALIDATION_FIELDS.forEach(({ id, allowNegative }) => {
        const input = document.getElementById(id);
        if (!input || input.dataset.rangeValidationAttached) return;
        input.dataset.rangeValidationAttached = '1';
        input.addEventListener('input', () => validateRangeField(id, allowNegative));
        input.addEventListener('blur', () => validateRangeField(id, allowNegative));
    });
}

// Vérifie tous les champs numériques d'une liste et renvoie les messages d'erreur groupés par
// libellé (position/ligne/rôle), pour bloquer la sauvegarde comme le fait déjà la validation des
// distributions — sans ce blocage, la validation "en direct" pourrait être contournée (saisie
// puis clic immédiat sur Enregistrer avant que l'événement input/blur n'ait eu lieu, ou simple
// oubli de corriger avant de valider).
function collectRangeErrors(fieldsWithLabels) {
    const errors = [];
    for (const { id, label, allowNegative } of fieldsWithLabels) {
        const el = document.getElementById(id);
        if (!el) continue;
        const { valid, reason } = validateRangeString(el.value, allowNegative, maxForConstraintField(id, allowNegative));
        if (!valid) errors.push(`${label} : ${reason}`);
    }
    return errors;
}

// Affiche/masque un message d'erreur sous le champ si un ou plusieurs tokens de la
// distribution saisie ne sont pas reconnus (ex: faute de frappe, format inconnu).
function validateDistributionField(inputId) {
    const input = document.getElementById(inputId);
    if (!input) return true;

    const { valid, invalidTokens } = validateDistributionString(input.value);
    const container = input.closest('.dist-preset-wrapper') || input;
    let errorEl = document.getElementById(`${inputId}-error`);

    if (!valid) {
        input.classList.add('input-error');
        if (!errorEl) {
            errorEl = document.createElement('div');
            errorEl.id = `${inputId}-error`;
            errorEl.className = 'dist-error-msg';
            container.parentNode.insertBefore(errorEl, container.nextSibling);
        }
        errorEl.textContent = `⚠️ Non reconnu : ${invalidTokens.join(', ')}`;
    } else {
        input.classList.remove('input-error');
        if (errorEl) errorEl.remove();
    }

    return valid;
}

function initDistributionValidation() {
    DISTRIBUTION_PRESET_FIELDS.forEach(id => {
        const input = document.getElementById(id);
        if (!input || input.dataset.validationAttached) return;
        input.dataset.validationAttached = '1';
        input.addEventListener('input', () => validateDistributionField(id));
        input.addEventListener('blur', () => validateDistributionField(id));
    });
}

// Ajoute juste un petit bouton ⚙️ à côté du champ existant, sans changer son id/comportement
function attachDistributionPresetButton(inputId) {
    const input = document.getElementById(inputId);
    if (!input || input.dataset.presetAttached) return;
    input.dataset.presetAttached = '1';

    const wrapper = document.createElement('div');
    wrapper.className = 'dist-preset-wrapper';
    input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dist-preset-btn';
    btn.title = 'Presets de distribution';
    btn.textContent = '⚙️';
    btn.onclick = (e) => {
        e.stopPropagation();
        openDistributionPresetModal(inputId);
    };
    wrapper.appendChild(btn);
}

// Crée la modal partagée une seule fois (ajoutée à la fin du body, centrée comme les autres modales)
function createDistributionPresetModal() {
    if (document.getElementById('distPresetModal')) return;

    const modal = document.createElement('div');
    modal.id = 'distPresetModal';
    modal.className = 'modal';
    modal.innerHTML = `
        <div class="modal-content" style="max-width: 640px;">
            <div class="modal-header">
                <div class="modal-title">📊 Presets de distribution</div>
                <button class="close-btn" onclick="closeDistributionPresetModal()">&times;</button>
            </div>
            <div id="distPresetModalBody" class="dist-preset-body-grid">
                ${DISTRIBUTION_PRESET_GROUPS.map(group => `
                    <div class="dist-preset-group">
                        <div class="dist-preset-group-label">${group.label}</div>
                        ${group.items.map(item => `
                            <label class="dist-preset-item">
                                <input type="checkbox" data-pattern="${item.pattern}">
                                <span class="dist-preset-pattern">${item.pattern}</span>
                                <span class="dist-preset-item-label">${item.label}</span>
                            </label>
                        `).join('')}
                    </div>
                `).join('')}
                <div class="dist-preset-legend">${DISTRIBUTION_PRESET_LEGEND}</div>
            </div>
            <div class="modal-footer">
                <button class="btn btn-secondary" onclick="closeDistributionPresetModal()">Annuler</button>
                <button class="btn btn-success" onclick="applyDistributionPresetModal()">✓ Valider</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);

    // Fermer si on clique sur l'overlay, en dehors du contenu (cf. setupOverlayCloseOnClickOutside)
    setupOverlayCloseOnClickOutside(modal, closeDistributionPresetModal);
}

function openDistributionPresetModal(inputId) {
    distPresetTargetInputId = inputId;
    const input = document.getElementById(inputId);
    const tokens = (input.value || '').trim().split(/\s+/).filter(Boolean);

    const modal = document.getElementById('distPresetModal');
    modal.querySelectorAll('input[type="checkbox"]').forEach(cb => {
        const patternTokens = cb.dataset.pattern.split(/\s+/);
        cb.checked = patternTokens.every(t => tokens.includes(t));
    });

    modal.style.display = 'block';
}

function closeDistributionPresetModal() {
    const modal = document.getElementById('distPresetModal');
    if (modal) modal.style.display = 'none';
    distPresetTargetInputId = null;
}

function applyDistributionPresetModal() {
    if (!distPresetTargetInputId) return;
    const input = document.getElementById(distPresetTargetInputId);
    const modal = document.getElementById('distPresetModal');
    if (!input || !modal) return;

    // On retire les patterns presets connus de la saisie actuelle (pour ne pas les dupliquer),
    // en conservant toute saisie manuelle qui n'est pas un preset, puis on rajoute les cases cochées
    const knownPatterns = DISTRIBUTION_PRESET_GROUPS.flatMap(g => g.items.flatMap(i => i.pattern.split(/\s+/)));
    const tokens = (input.value || '').trim().split(/\s+/).filter(Boolean);
    const remaining = tokens.filter(t => !knownPatterns.includes(t));

    const resultSet = new Set(remaining);
    modal.querySelectorAll('input[type="checkbox"]:checked').forEach(cb => {
        cb.dataset.pattern.split(/\s+/).forEach(t => resultSet.add(t));
    });

    input.value = Array.from(resultSet).join(' ');
    closeDistributionPresetModal();
}

document.addEventListener('DOMContentLoaded', initDistributionPresets);
document.addEventListener('DOMContentLoaded', initDistributionValidation);
document.addEventListener('DOMContentLoaded', initRangeValidation);

// ========================================
// PRESETS DE POINTS (HCP) — bouton + modal cochable, sur le même principe que les distributions
// ========================================

const HCP_PRESET_GROUPS = [
    {
        label: 'Ouvertures',
        items: [
            { pattern: '6-10', label: '6-10' },
            { pattern: '12-14', label: '12-14' },
            { pattern: '15-17', label: '15-17' },
            { pattern: '18-19', label: '18-19' },
            { pattern: '20-21', label: '20-21' },
            { pattern: '22-23', label: '22-23' },
            { pattern: '24+', label: '24+' }
        ]
    },
    {
        label: 'Réponses',
        items: [
            { pattern: '0-5', label: '0-5' },
            { pattern: '6-10', label: '6-10' },
            { pattern: '10-11', label: '10-11' },
            { pattern: '12-15', label: '12-15' },
            { pattern: '16-17', label: '16-17' },
            { pattern: '18-19', label: '18-19' },
            { pattern: '20+', label: '20+' }
        ]
    }
];

// Champs de points sur lesquels attacher le bouton presets
const HCP_PRESET_FIELDS = [
    'modal-n-hcp', 'modal-e-hcp', 'modal-s-hcp', 'modal-w-hcp',
    'line-ns-hcp', 'line-ew-hcp',
    'bidOpenerHcp', 'bidResponderHcp', 'bidOpp1Hcp', 'bidOpp2Hcp'
];

let hcpPresetTargetInputId = null;

function initHcpPresets() {
    createHcpPresetModal();
    HCP_PRESET_FIELDS.forEach(attachHcpPresetButton);
}

// Ajoute juste un petit bouton 🎯 à côté du champ existant, sans changer son id/comportement
function attachHcpPresetButton(inputId) {
    const input = document.getElementById(inputId);
    if (!input || input.dataset.presetAttached) return;
    input.dataset.presetAttached = '1';

    const wrapper = document.createElement('div');
    wrapper.className = 'dist-preset-wrapper';
    input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dist-preset-btn';
    btn.title = 'Presets de points';
    btn.textContent = '🎯';
    btn.onclick = (e) => {
        e.stopPropagation();
        openHcpPresetModal(inputId);
    };
    wrapper.appendChild(btn);
}

// Crée la modal partagée une seule fois (réutilise les mêmes styles que la modal de distributions)
function createHcpPresetModal() {
    if (document.getElementById('hcpPresetModal')) return;

    const modal = document.createElement('div');
    modal.id = 'hcpPresetModal';
    modal.className = 'modal';
    modal.innerHTML = `
        <div class="modal-content" style="max-width: 480px;">
            <div class="modal-header">
                <div class="modal-title">🎯 Presets de points</div>
                <button class="close-btn" onclick="closeHcpPresetModal()">&times;</button>
            </div>
            <div id="hcpPresetModalBody">
                ${HCP_PRESET_GROUPS.map(group => `
                    <div class="dist-preset-group">
                        <div class="dist-preset-group-label">${group.label}</div>
                        ${group.items.map(item => `
                            <label class="dist-preset-item">
                                <input type="checkbox" data-pattern="${item.pattern}">
                                <span class="dist-preset-pattern">${item.pattern}</span>
                                <span class="dist-preset-item-label">${item.label}</span>
                            </label>
                        `).join('')}
                    </div>
                `).join('')}
            </div>
            <div class="modal-footer">
                <button class="btn btn-secondary" onclick="closeHcpPresetModal()">Annuler</button>
                <button class="btn btn-success" onclick="applyHcpPresetModal()">✓ Valider</button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);

    setupOverlayCloseOnClickOutside(modal, closeHcpPresetModal);
}

function openHcpPresetModal(inputId) {
    hcpPresetTargetInputId = inputId;
    const input = document.getElementById(inputId);
    const segments = (input.value || '').split(/\s+OU\s+/i).map(s => s.trim()).filter(Boolean);

    const modal = document.getElementById('hcpPresetModal');
    modal.querySelectorAll('input[type="checkbox"]').forEach(cb => {
        cb.checked = segments.includes(cb.dataset.pattern);
    });

    modal.style.display = 'block';
}

function closeHcpPresetModal() {
    const modal = document.getElementById('hcpPresetModal');
    if (modal) modal.style.display = 'none';
    hcpPresetTargetInputId = null;
}

function applyHcpPresetModal() {
    if (!hcpPresetTargetInputId) return;
    const input = document.getElementById(hcpPresetTargetInputId);
    const modal = document.getElementById('hcpPresetModal');
    if (!input || !modal) return;

    // On retire les presets connus de la saisie actuelle (pour ne pas les dupliquer), on garde
    // toute plage manuelle qui n'est pas un preset, puis on rajoute les cases cochées
    const knownPatterns = HCP_PRESET_GROUPS.flatMap(g => g.items.map(i => i.pattern));
    const segments = (input.value || '').split(/\s+OU\s+/i).map(s => s.trim()).filter(Boolean);
    const remaining = segments.filter(s => !knownPatterns.includes(s));

    modal.querySelectorAll('input[type="checkbox"]:checked').forEach(cb => {
        if (!remaining.includes(cb.dataset.pattern)) remaining.push(cb.dataset.pattern);
    });

    input.value = remaining.join(' OU ');
    closeHcpPresetModal();
}

document.addEventListener('DOMContentLoaded', initHcpPresets);

// ========================================
// FERMETURE DES MODALES : clic en dehors, sans casser la sélection de texte
// ========================================
//
// Avant : onclick="if(event.target===this) close()" sur le fond de la modale.
// Problème : quand on sélectionne du texte dans un champ en cliquant-glissant, si le curseur
// dépasse le cadre de la modale, le mouseup se produit sur le fond -> la modale se ferme.
// Fix : on ne ferme que si le mousedown ET le mouseup ont tous les deux démarré/fini sur le fond
// lui-même (donc pas un clic-glissé commencé à l'intérieur du contenu).
function setupOverlayCloseOnClickOutside(overlay, closeFn) {
    let mouseDownOnOverlay = false;

    overlay.addEventListener('mousedown', (e) => {
        mouseDownOnOverlay = (e.target === overlay);
    });

    overlay.addEventListener('mouseup', (e) => {
        if (mouseDownOnOverlay && e.target === overlay) {
            closeFn();
        }
        mouseDownOnOverlay = false;
    });
}

function initOverlayCloseHandlers() {
    const relationModal = document.getElementById('relationConstraintsModal');
    if (relationModal) setupOverlayCloseOnClickOutside(relationModal, closeRelationConstraintsModal);
    const handModal = document.getElementById('handConstraintsModal');
    if (handModal) setupOverlayCloseOnClickOutside(handModal, cancelHandConstraintsModal);

    const lineModal = document.getElementById('lineConstraintsModal');
    if (lineModal) setupOverlayCloseOnClickOutside(lineModal, cancelLineConstraintsModal);

    const biddingModal = document.getElementById('biddingSequenceModal');
    if (biddingModal) setupOverlayCloseOnClickOutside(biddingModal, closeBiddingSequenceModal);

    const statsModal = document.getElementById('statsModal');
    if (statsModal) setupOverlayCloseOnClickOutside(statsModal, closeStatsModal);
}

document.addEventListener('DOMContentLoaded', initOverlayCloseHandlers);

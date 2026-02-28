// ============================================================
//  E-COMMERCE IMAGE EXPORTER v4.0 — Perfis + Sub-perfis
//  Plugin UXP para Adobe Photoshop
// ============================================================

const { app, core } = require("photoshop");
const { executeAsModal } = core;
const { batchPlay } = require("photoshop").action;
const uxpfs = require("uxp").storage;
const localFS = uxpfs.localFileSystem;
const { entrypoints } = require("uxp");

// ============================================================
//  SEÇÃO 1 — MODELO DE DADOS E PERSISTÊNCIA
// ============================================================

const STORAGE_KEY = "ecommerce_exporter_profiles";
const GROUP_STORAGE_KEY = "ecommerce_exporter_profile_groups";
const LEGACY_AUTO_GROUP_LABEL = "Geral";
const UNGROUPED_SECTION_ID = "__ungrouped__";
const UNGROUPED_SECTION_LABEL = "Nao agrupados";
let PROJECT_VERSION = "1.0.0";
try {
  const manifestData = require("./manifest.json");
  if (manifestData && manifestData.version) PROJECT_VERSION = manifestData.version;
} catch (e) {}

function defaultSubProfile(label) {
  return {
    id: generateId(),
    label: label || "Padrão",
    resolutions: [{ width: 1000, height: 1000 }],
    dpi: 72,
    padding: 0,
    bgMode: "solid", bgColor: "FFFFFF",
    productKnownLayers: "PRODUTO",
    productActiveLayers: "PRODUTO",
    scaleMode: "manual", scaleValue: 100,
    anchorH: "center", anchorV: "center",
    offsetX: 0, offsetY: 0,
    knownLayers: "PRODUTO, CENARIO, FUNDO",
    visibleLayers: "PRODUTO",
    productTags: "",
    locked: false
  };
}

const DEFAULT_PROFILES = [];
const BUNDLED_PROFILE_IDS = new Set(["mercadolivre", "instagram"]);

function migrateSubProfile(sp) {
  if (!sp.knownLayers) sp.knownLayers = sp.visibleLayers || "PRODUTO";
  if (sp.productTags === undefined) sp.productTags = "";
  if (sp.locked === undefined) sp.locked = false;
  if (sp.bgMode === undefined) {
    sp.bgMode = sp.whiteBackground ? "solid" : "transparent";
    sp.bgColor = "FFFFFF";
    delete sp.whiteBackground;
  }
  if (sp.scaleMode === undefined) { sp.scaleMode = "manual"; sp.scaleValue = 100; }
  if (sp.anchorH === undefined) { sp.anchorH = "center"; sp.anchorV = "center"; sp.offsetX = 0; sp.offsetY = 0; }
  // Migrar productLayer antigo para novo formato de chips
  if (sp.productLayer && !sp.productKnownLayers) {
    sp.productKnownLayers = sp.productLayer;
    sp.productActiveLayers = sp.productLayer;
    delete sp.productLayer;
  }
  if (!sp.productKnownLayers) sp.productKnownLayers = "PRODUTO";
  if (!sp.productActiveLayers) sp.productActiveLayers = sp.productKnownLayers;
  if (!sp.id) sp.id = generateId();
  // Migrar width/height antigo para resolutions
  if (!sp.resolutions) {
    sp.resolutions = [{ width: sp.width || 1000, height: sp.height || 1000 }];
    delete sp.width;
    delete sp.height;
  }
}

function loadProfiles() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Migrar perfis antigos (sem subProfiles) para novo formato
        parsed.forEach(p => {
          if (!p.subProfiles) {
            // Perfil antigo plano → converter para container + 1 sub-perfil
            const sp = { ...p, id: generateId(), label: "Padrão" };
            delete sp.subProfiles;
            migrateSubProfile(sp);
            p.subProfiles = [sp];
            // Limpar campos planos do container
            delete p.width; delete p.height; delete p.padding;
            delete p.bgMode; delete p.bgColor; delete p.productLayer;
            delete p.scaleMode; delete p.scaleValue;
            delete p.anchorH; delete p.anchorV; delete p.offsetX; delete p.offsetY;
            delete p.knownLayers; delete p.visibleLayers;
            delete p.whiteBackground;
          } else {
            p.subProfiles.forEach(sp => migrateSubProfile(sp));
          }
        });
        return parsed.filter(p => !BUNDLED_PROFILE_IDS.has(p.id));
      }
    }
  } catch (e) {
    console.warn("Erro ao carregar perfis do localStorage:", e);
  }
  return JSON.parse(JSON.stringify(DEFAULT_PROFILES));
}

function saveProfiles(list) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

function generateId() {
  return "p_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
}

function generateGroupId() {
  return "g_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
}

function normalizeGroupLabel(label) {
  const clean = (label || "")
    .toString()
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
  return clean || "Grupo";
}

function normalizeGroupToken(label) {
  return normalizeGroupLabel(label)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR");
}

function isReservedUngroupedLabel(label) {
  const normalized = normalizeGroupToken(label);
  return normalized === normalizeGroupToken(UNGROUPED_SECTION_LABEL)
    || normalized === "nao agrupado"
    || normalized === "sem grupo";
}

function loadProfileGroups() {
  try {
    const raw = localStorage.getItem(GROUP_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(group => group && typeof group.id === "string")
      .map(group => ({
        id: group.id,
        label: normalizeGroupLabel(group.label)
      }));
  } catch (e) {
    console.warn("Erro ao carregar grupos do localStorage:", e);
    return [];
  }
}

function saveProfileGroups(list) {
  localStorage.setItem(GROUP_STORAGE_KEY, JSON.stringify(list));
}

function reconcileProfilesAndGroups(profileList, groupList) {
  let changed = false;
  let nextGroups = Array.isArray(groupList) ? groupList : [];

  nextGroups = nextGroups
    .filter(group => group && typeof group.id === "string")
    .map(group => {
      const normalizedLabel = normalizeGroupLabel(group.label);
      if (normalizedLabel !== group.label) changed = true;
      return { id: group.id, label: normalizedLabel };
    });

  const seen = new Set();
  nextGroups = nextGroups.filter(group => {
    if (seen.has(group.id)) {
      changed = true;
      return false;
    }
    seen.add(group.id);
    return true;
  });

  const reservedGroupIds = new Set(
    nextGroups
      .filter(group => isReservedUngroupedLabel(group.label))
      .map(group => group.id)
  );
  if (reservedGroupIds.size > 0) {
    nextGroups = nextGroups.filter(group => !reservedGroupIds.has(group.id));
    changed = true;
  }

  const validGroupIds = new Set(nextGroups.map(group => group.id));
  profileList.forEach(profile => {
    const currentGroupId = profile.groupId || null;
    if (currentGroupId && !validGroupIds.has(currentGroupId)) {
      profile.groupId = null;
      changed = true;
    }
    if (!currentGroupId && profile.groupId !== null) {
      profile.groupId = null;
      changed = true;
    }
  });

  // Migração: remove o grupo automatico "Geral" criado na versao anterior.
  if (nextGroups.length === 1) {
    const maybeLegacy = nextGroups[0];
    const isLegacyName = maybeLegacy.label.toLocaleLowerCase("pt-BR") === LEGACY_AUTO_GROUP_LABEL.toLocaleLowerCase("pt-BR");
    const allInsideLegacy = profileList.every(profile => profile.groupId === maybeLegacy.id);
    if (isLegacyName && allInsideLegacy) {
      profileList.forEach(profile => { profile.groupId = null; });
      nextGroups = [];
      changed = true;
    }
  }

  return { groups: nextGroups, changed };
}

let profiles = loadProfiles();
let profileGroups = loadProfileGroups();
const reconciledData = reconcileProfilesAndGroups(profiles, profileGroups);
profileGroups = reconciledData.groups;
if (reconciledData.changed) {
  saveProfiles(profiles);
  saveProfileGroups(profileGroups);
}

// ============================================================
//  SEÇÃO 2 — REFERÊNCIAS DA UI
// ============================================================

// Views
const elViewList      = document.getElementById("viewList");
const elViewSubList   = document.getElementById("viewSubList");
const elViewConfig    = document.getElementById("viewConfig");

// View 1 — Lista de perfis
const elProfileList   = document.getElementById("profileList");
const elBtnNewGroup   = document.getElementById("btnNewGroup");
const elBtnNewGroupTop = document.getElementById("btnNewGroupTop");
const elBtnNewProfile = document.getElementById("btnNewProfile");

// View 2 — Sub-perfis
const elSubProfileList   = document.getElementById("subProfileList");
const elSubListTitle     = document.getElementById("subListTitle");
const elBtnBackToList    = document.getElementById("btnBackToList");
const elBtnNewSub        = document.getElementById("btnNewSub");
const elBtnRenameProfile = document.getElementById("btnRenameProfile");
const elBtnDeleteProfile = document.getElementById("btnDeleteProfile");

// View 3 — Config do sub-perfil
const elConfigTitle     = document.getElementById("configTitle");
const elBtnBackToSubs   = document.getElementById("btnBackToSubs");
const elName            = document.getElementById("inputName");
const elResolutionList  = document.getElementById("resolutionList");
const elBtnAddRes       = document.getElementById("btnAddResolution");
const elChkTransparent  = document.getElementById("chkTransparent");
const elBgColorRow      = document.querySelector(".bg-color-row");
const elColorPreview    = document.getElementById("colorPreview");
const elBgColor         = document.getElementById("inputBgColor");
const elScaleValue      = document.getElementById("inputScaleValue");
const elDpi             = document.getElementById("inputDpi");
const elOffsetX         = document.getElementById("inputOffsetX");
const elOffsetY         = document.getElementById("inputOffsetY");
const elChipContainer   = document.getElementById("chipContainer");
const elNewLayer        = document.getElementById("inputNewLayer");
const elBtnAddLayer     = document.getElementById("btnAddLayer");
const elBtnClearLayers  = document.getElementById("btnClearLayers");
const elProductTagContainer = document.getElementById("productTagContainer");
const elNewProductTag       = document.getElementById("inputNewProductTag");
const elBtnAddProductTag    = document.getElementById("btnAddProductTag");
const elProductTagSuggestions = document.getElementById("productTagSuggestions");
const elBtnSave         = document.getElementById("btnSave");
const elBtnDeleteSub    = document.getElementById("btnDeleteSub");
const elAnchorDots      = document.querySelectorAll(".anchor-dot");
const elConfigLockBanner = document.getElementById("configLockBanner");

// Footer + status
const elBtnProcess = document.getElementById("btnProcess");
const elBtnProcessBatch = document.getElementById("btnProcessBatch");
const elStatus     = document.getElementById("statusMsg");
const elStatusVersion = document.getElementById("statusVersion");

// Export overlay
const elExportOverlay  = document.getElementById("exportOverlay");
const elExportModalTitle = document.getElementById("exportModalTitle");
const elExportCheckList  = document.getElementById("exportCheckList");
const elBtnExportSelected = document.getElementById("btnExportSelected");
const elBtnExportCancel   = document.getElementById("btnExportCancel");
const elBtnExportClose    = document.getElementById("btnExportClose");
const elBatchExportOverlay   = document.getElementById("batchExportOverlay");
const elBatchExportProfileList = document.getElementById("batchExportProfileList");
const elBatchExportListWrap = elBatchExportProfileList ? elBatchExportProfileList.parentElement : null;
const elBatchExportSummary   = document.getElementById("batchExportSummary");
const elBatchExportTagFilter = document.getElementById("batchExportTagFilter");
const elBatchExportTagSuggestions = document.getElementById("batchExportTagSuggestions");
const elBatchExportVariantFilter = document.getElementById("batchExportVariantFilter");
const elBatchExportVariantSuggestions = document.getElementById("batchExportVariantSuggestions");
const elBatchExportTagFilterRow = elBatchExportTagSuggestions
  ? elBatchExportTagSuggestions.parentElement
  : null;
const elBatchExportVariantFilterRow = elBatchExportVariantSuggestions
  ? elBatchExportVariantSuggestions.parentElement
  : null;
const elBatchExportNameError = document.getElementById("batchExportNameError");
const elBtnBatchSelectAll    = document.getElementById("btnBatchSelectAll");
const elBtnBatchClearAll     = document.getElementById("btnBatchClearAll");
const elBtnBatchExportSelected = document.getElementById("btnBatchExportSelected");
const elBtnBatchExportCancel   = document.getElementById("btnBatchExportCancel");
const elBtnBatchExportClose    = document.getElementById("btnBatchExportClose");
const elConfirmOverlay    = document.getElementById("confirmOverlay");
const elConfirmMessage    = document.getElementById("confirmMessage");
const elBtnConfirmCancel  = document.getElementById("btnConfirmCancel");
const elBtnConfirmDelete  = document.getElementById("btnConfirmDelete");
const elProcessingOverlay = document.getElementById("processingOverlay");
const elProcessingOverlayText = document.getElementById("processingOverlayText");
const elProcessingSpinnerRing = document.getElementById("processingSpinnerRing");
const elProcessingSpinnerValue = document.getElementById("processingSpinnerValue");

// ============================================================
//  SEÇÃO 3 — ESTADO
// ============================================================

let activeProfileId    = profiles.length > 0 ? profiles[0].id : null;
let activeGroupId      = null;
let activeSubProfileId = null;  // variante selecionada na tela 2
let currentProfileId   = null; // perfil aberto na tela 2
let editingSubId       = null; // sub-perfil aberto na tela 3
let editingGroupId     = null;
let creatingGroupId    = null;
let groupEditDraft     = "";
let confirmResolver    = null;
let statusTimeoutId    = null;
let batchGroupOptions  = [];
let batchVariantGroups = [];
let expandedGroupIds   = new Set();
let productTagSuggestionItems = [];
let productTagSuggestionIndex = -1;
let batchTagFilterSuggestionItems = [];
let batchTagFilterSuggestionIndex = -1;
let batchVariantNameSuggestionItems = [];
let batchVariantNameSuggestionIndex = -1;
let lastExportTextInput = null;
const STATUS_VISIBLE_MS = 3000;
let isProcessingExport = false;
let processingProgressTotal = 0;
let processingProgressDone = 0;
let processingRingCircumference = 0;

if (activeProfileId) {
  const activeProfile = profiles.find(profile => profile.id === activeProfileId);
  if (activeProfile && activeProfile.groupId && getGroupById(activeProfile.groupId)) {
    activeGroupId = activeProfile.groupId;
  }
}

const elFooter = document.querySelector(".panel-footer");

function showView(name) {
  elViewList.style.display    = name === "list"    ? "block" : "none";
  elViewSubList.style.display = name === "sublist" ? "block" : "none";
  elViewConfig.style.display  = name === "config"  ? "block" : "none";
  // Footer so aparece na tela de lista
  elFooter.style.display = name === "list" ? "block" : "none";
}

function isSubProfileLocked(sp) {
  return !!(sp && sp.locked);
}

function setConfigLockedState(locked) {
  const isLocked = !!locked;
  if (elViewConfig) {
    elViewConfig.classList.toggle("variant-locked", isLocked);
  }
  if (elConfigLockBanner) {
    elConfigLockBanner.style.display = isLocked ? "block" : "none";
  }

  if (elViewConfig) {
    const controls = elViewConfig.querySelectorAll(
      ".config-page input, .config-page button, .config-page select, .config-page textarea"
    );
    controls.forEach((control) => {
      control.disabled = isLocked;
    });
  }

  if (elBtnSave) {
    elBtnSave.disabled = isLocked;
  }
}

// ============================================================
//  SEÇÃO 4 — TELA 1: LISTA DE PERFIS
// ============================================================

function getGroupById(groupId) {
  return profileGroups.find(group => group.id === groupId) || null;
}

function ensureGroupStateSync() {
  const synced = reconcileProfilesAndGroups(profiles, profileGroups);
  profileGroups = synced.groups;

  if (synced.changed) {
    saveProfiles(profiles);
    saveProfileGroups(profileGroups);
  }

  if (!activeGroupId || !getGroupById(activeGroupId)) {
    activeGroupId = null;
  }

  const validGroupIds = new Set(profileGroups.map(group => String(group.id)));
  expandedGroupIds = new Set(
    Array.from(expandedGroupIds).filter(groupId => validGroupIds.has(String(groupId)))
  );
}

function isGroupCollapsed(groupId) {
  return !expandedGroupIds.has(String(groupId));
}

function toggleGroupCollapsed(groupId) {
  const targetId = String(groupId);
  if (expandedGroupIds.has(targetId)) {
    expandedGroupIds.delete(targetId);
  } else {
    expandedGroupIds.add(targetId);
  }
}

function getNextGroupLabel() {
  const usedLabels = new Set(
    profileGroups.map(group => group.label.toLocaleLowerCase("pt-BR"))
  );
  let n = 1;
  while (usedLabels.has(`grupo ${n}`.toLocaleLowerCase("pt-BR"))) n++;
  return `Grupo ${n}`;
}

function getUngroupedProfiles() {
  return profiles.filter(profile => !profile.groupId || !getGroupById(profile.groupId));
}

function focusGroupEditInput() {
  if (!editingGroupId) return;
  const input = document.getElementById(`groupNameInput-${editingGroupId}`);
  if (!input) return;
  input.focus();
  input.select();
}

function beginGroupEdit(groupId, isCreating = false, initialValue = null) {
  if (groupId === UNGROUPED_SECTION_ID) {
    editingGroupId = UNGROUPED_SECTION_ID;
    creatingGroupId = null;
    groupEditDraft = initialValue !== null ? initialValue : getNextGroupLabel();
    renderProfileList();
    setTimeout(() => focusGroupEditInput(), 0);
    return;
  }

  const group = getGroupById(groupId);
  if (!group) return;

  editingGroupId = groupId;
  creatingGroupId = isCreating ? groupId : null;
  groupEditDraft = initialValue !== null ? initialValue : group.label;
  renderProfileList();
  setTimeout(() => focusGroupEditInput(), 0);
}

function commitGroupEdit(groupId, rawLabel) {
  if (groupId === UNGROUPED_SECTION_ID) {
    const cleanRaw = (rawLabel || "").trim();
    if (!cleanRaw) {
      showStatus("Nome do grupo e obrigatorio.", "error");
      focusGroupEditInput();
      return false;
    }

    const finalLabel = normalizeGroupLabel(cleanRaw);
    if (isReservedUngroupedLabel(finalLabel)) {
      showStatus(`"${finalLabel}" e reservado para perfis nao agrupados. Escolha outro nome.`, "error");
      focusGroupEditInput();
      return false;
    }
    const newGroup = {
      id: generateGroupId(),
      label: finalLabel
    };

    const ungrouped = getUngroupedProfiles();
    ungrouped.forEach(profile => {
      profile.groupId = newGroup.id;
    });

    profileGroups.push(newGroup);
    activeGroupId = newGroup.id;

    saveProfiles(profiles);
    saveProfileGroups(profileGroups);

    editingGroupId = null;
    creatingGroupId = null;
    groupEditDraft = "";

    renderProfileList();
    showStatus(`Grupo "${finalLabel}" criado com ${ungrouped.length} perfil(is).`, "success");
    return true;
  }

  const group = getGroupById(groupId);
  if (!group) return false;

  const cleanRaw = (rawLabel || "").trim();
  if (!cleanRaw) {
    showStatus("Nome do grupo e obrigatorio.", "error");
    focusGroupEditInput();
    return false;
  }

  const finalLabel = normalizeGroupLabel(cleanRaw);
  const currentNormalized = normalizeGroupLabel(group.label).toLocaleLowerCase("pt-BR");
  const nextNormalized = finalLabel.toLocaleLowerCase("pt-BR");
  if (isReservedUngroupedLabel(finalLabel) && currentNormalized !== nextNormalized) {
    showStatus(`"${finalLabel}" e reservado para perfis nao agrupados. Escolha outro nome.`, "error");
    focusGroupEditInput();
    return false;
  }
  group.label = finalLabel;
  saveProfileGroups(profileGroups);

  editingGroupId = null;
  creatingGroupId = null;
  groupEditDraft = "";

  renderProfileList();
  showStatus(`Grupo "${finalLabel}" salvo.`, "success");
  return true;
}

function cancelGroupEdit(groupId) {
  if (groupId === UNGROUPED_SECTION_ID) {
    editingGroupId = null;
    creatingGroupId = null;
    groupEditDraft = "";
    renderProfileList();
    return;
  }

  if (creatingGroupId === groupId) {
    const idx = profileGroups.findIndex(group => group.id === groupId);
    if (idx >= 0) {
      profileGroups.splice(idx, 1);
      saveProfileGroups(profileGroups);
    }
    if (activeGroupId === groupId) activeGroupId = null;
  }

  editingGroupId = null;
  creatingGroupId = null;
  groupEditDraft = "";
  renderProfileList();
}

async function onDeleteUngroupedProfiles() {
  const ungrouped = getUngroupedProfiles();
  if (ungrouped.length === 0) {
    showStatus(`Nao ha perfis em "${UNGROUPED_SECTION_LABEL}" para excluir.`, "warning");
    return;
  }

  const confirmed = await askDeleteConfirmation(
    `Deseja excluir ${ungrouped.length} perfil(is) de "${UNGROUPED_SECTION_LABEL}"?`
  );
  if (!confirmed) return;

  const idsToDelete = new Set(ungrouped.map(profile => profile.id));
  profiles = profiles.filter(profile => !idsToDelete.has(profile.id));

  if (activeProfileId && idsToDelete.has(activeProfileId)) {
    activeProfileId = profiles.length > 0 ? profiles[0].id : null;
    const activeProfile = profiles.find(profile => profile.id === activeProfileId);
    activeGroupId = (activeProfile && activeProfile.groupId && getGroupById(activeProfile.groupId))
      ? activeProfile.groupId
      : null;
  }

  saveProfiles(profiles);
  renderProfileList();
  showStatus(`${ungrouped.length} perfil(is) de "${UNGROUPED_SECTION_LABEL}" excluido(s).`, "success");
}

async function onDeleteGroup(groupId) {
  const group = getGroupById(groupId);
  if (!group) return;

  const profilesInGroup = profiles.filter(profile => profile.groupId === groupId);
  const profileCount = profilesInGroup.length;
  if (profileCount > 0) {
    const message = `Deseja excluir o grupo "${group.label}" e ${profileCount} perfil(is) desse grupo?`;
    const confirmed = await askDeleteConfirmation(message);
    if (!confirmed) return;
  }

  const deletedProfileIds = new Set(profilesInGroup.map(profile => profile.id));
  if (deletedProfileIds.size > 0) {
    profiles = profiles.filter(profile => !deletedProfileIds.has(profile.id));
  }

  const targetId = String(groupId);
  const beforeLen = profileGroups.length;
  profileGroups = profileGroups.filter(item => String(item.id) !== targetId);
  if (profileGroups.length === beforeLen) {
    profileGroups = profileGroups.filter(item => item.label !== group.label);
  }
  expandedGroupIds.delete(targetId);

  if (currentProfileId && deletedProfileIds.has(currentProfileId)) {
    currentProfileId = null;
    activeSubProfileId = null;
    editingSubId = null;
  }
  if (activeProfileId && deletedProfileIds.has(activeProfileId)) {
    activeProfileId = profiles.length > 0 ? profiles[0].id : null;
  }
  if (activeProfileId) {
    const activeProfile = profiles.find(profile => profile.id === activeProfileId);
    activeGroupId = (activeProfile && activeProfile.groupId && getGroupById(activeProfile.groupId))
      ? activeProfile.groupId
      : null;
  } else {
    activeGroupId = null;
  }
  if (activeGroupId === groupId) activeGroupId = null;

  if (editingGroupId === groupId) {
    editingGroupId = null;
    creatingGroupId = null;
    groupEditDraft = "";
  }

  saveProfiles(profiles);
  saveProfileGroups(profileGroups);
  localStorage.setItem(GROUP_STORAGE_KEY, JSON.stringify(profileGroups));
  renderProfileList();
  if (profileCount > 0) {
    showStatus(`Grupo "${group.label}" e ${profileCount} perfil(is) excluido(s).`, "success");
  } else {
    showStatus(`Grupo "${group.label}" excluido.`, "success");
  }
}

function getGroupCountLabel(count) {
  if (count === 1) return "1 perfil";
  return `${count} perfis`;
}

function getGroupAppendIndex(list, groupId) {
  const normalizedGroupId = (groupId && getGroupById(groupId)) ? groupId : null;

  const getZoneOrder = (id) => {
    if (!id) return 0;
    const idx = profileGroups.findIndex(group => group.id === id);
    return idx >= 0 ? idx + 1 : profileGroups.length + 1;
  };

  let lastInGroup = -1;
  for (let i = 0; i < list.length; i++) {
    const currentGroupId = (list[i].groupId && getGroupById(list[i].groupId)) ? list[i].groupId : null;
    if (currentGroupId === normalizedGroupId) lastInGroup = i;
  }
  if (lastInGroup >= 0) return lastInGroup + 1;

  const targetGroupOrder = getZoneOrder(normalizedGroupId);

  for (let i = 0; i < list.length; i++) {
    const currentProfileGroupId = (list[i].groupId && getGroupById(list[i].groupId)) ? list[i].groupId : null;
    const currentOrder = getZoneOrder(currentProfileGroupId);
    if (currentOrder > targetGroupOrder) return i;
  }
  return list.length;
}

function insertProfileIntoGroup(profile, groupId) {
  const targetGroupId = (groupId && getGroupById(groupId)) ? groupId : null;

  profile.groupId = targetGroupId;
  const next = profiles.slice();
  const insertIndex = getGroupAppendIndex(next, targetGroupId);
  next.splice(insertIndex, 0, profile);
  profiles = next;
  return targetGroupId;
}

function createProfileCard(profile, groupId) {
  const card = document.createElement("div");
  card.className = "profile-card" + (profile.id === activeProfileId ? " active" : "");
  card.dataset.id = profile.id;
  card.dataset.groupId = groupId || "";

  const info = document.createElement("div");
  info.className = "profile-card-info";

  const nameEl = document.createElement("div");
  nameEl.className = "profile-card-name";
  nameEl.textContent = profile.label;

  const details = document.createElement("div");
  details.className = "profile-card-details";
  const subCount = profile.subProfiles ? profile.subProfiles.length : 0;
  details.textContent = subCount === 1 ? "1 variante" : `${subCount} variantes`;

  info.appendChild(nameEl);
  info.appendChild(details);

  const actions = document.createElement("div");
  actions.className = "profile-card-actions";

  const menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.className = "profile-card-menu";
  menuBtn.title = "Configuracoes";

  card.addEventListener("click", (e) => {
    if (actions.contains(e.target)) return;
    activeProfileId = profile.id;
    activeGroupId = groupId;
    renderProfileList();
  });

  card.addEventListener("dblclick", (e) => {
    if (actions.contains(e.target)) return;
    activeProfileId = profile.id;
    activeGroupId = groupId;
    openSubList(profile.id);
  });

  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    activeProfileId = profile.id;
    activeGroupId = groupId;
    openSubList(profile.id);
  });

  actions.appendChild(menuBtn);

  card.appendChild(info);
  card.appendChild(actions);
  return card;
}

function renderProfileList() {
  ensureGroupStateSync();
  elProfileList.innerHTML = "";

  const buildGroupSection = (groupId, label, groupProfiles, emptyText) => {
    const groupWrapper = document.createElement("div");
    groupWrapper.className = "profile-group";
    groupWrapper.dataset.groupId = groupId || "";

    const isRealGroup = !!groupId;
    if (isRealGroup && activeGroupId === groupId) {
      groupWrapper.classList.add("active");
    }

    const header = document.createElement("div");
    header.className = "profile-group-header";

    const titleWrap = document.createElement("div");
    titleWrap.className = "profile-group-title-wrap";

    const sectionEditId = isRealGroup ? groupId : UNGROUPED_SECTION_ID;
    const isEditingThisGroup = editingGroupId === sectionEditId;
    const isCollapsed = isRealGroup && !isEditingThisGroup ? isGroupCollapsed(groupId) : false;
    if (isCollapsed) groupWrapper.classList.add("collapsed");

    if (isEditingThisGroup) {
      const renameInline = document.createElement("div");
      renameInline.className = "group-rename-inline";

      const input = document.createElement("input");
      input.type = "text";
      input.id = `groupNameInput-${sectionEditId}`;
      input.placeholder = "Nome do grupo";
      input.value = groupEditDraft;
      input.addEventListener("input", () => {
        groupEditDraft = input.value;
      });

      const btnSaveGroup = document.createElement("button");
      btnSaveGroup.className = "profile-group-action";
      btnSaveGroup.textContent = "Salvar";
      btnSaveGroup.addEventListener("click", () => {
        commitGroupEdit(sectionEditId, input.value);
      });

      const btnCancelGroup = document.createElement("button");
      btnCancelGroup.className = "profile-group-action";
      btnCancelGroup.textContent = "Cancelar";
      btnCancelGroup.addEventListener("click", () => {
        cancelGroupEdit(sectionEditId);
      });

      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commitGroupEdit(sectionEditId, input.value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          cancelGroupEdit(sectionEditId);
        }
      });

      renameInline.appendChild(input);
      renameInline.appendChild(btnSaveGroup);
      renameInline.appendChild(btnCancelGroup);
      titleWrap.appendChild(renameInline);
    } else {
      const title = document.createElement("div");
      title.className = "profile-group-title";
      title.textContent = label;

      const count = document.createElement("div");
      count.className = "profile-group-count";
      count.textContent = getGroupCountLabel(groupProfiles.length);

      titleWrap.appendChild(title);
      titleWrap.appendChild(count);

      if (isRealGroup) {
        titleWrap.classList.add("is-collapsible");
        titleWrap.setAttribute("role", "button");
        titleWrap.setAttribute("tabindex", "0");
        titleWrap.setAttribute("aria-pressed", String(activeGroupId === groupId));
        titleWrap.addEventListener("click", () => {
          activeGroupId = groupId;
          renderProfileList();
        });
        titleWrap.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activeGroupId = groupId;
            renderProfileList();
          }
        });
      }
    }

    header.appendChild(titleWrap);

    if (!isEditingThisGroup) {
      const actions = document.createElement("div");
      actions.className = "profile-group-actions";

      const btnAddProfileGroup = document.createElement("button");
      btnAddProfileGroup.className = "profile-group-action";
      btnAddProfileGroup.textContent = "+ Perfil";
      btnAddProfileGroup.addEventListener("click", (e) => {
        e.stopPropagation();
        onNewProfile(groupId || null);
      });

      actions.appendChild(btnAddProfileGroup);

      const btnRenameGroup = document.createElement("button");
      btnRenameGroup.className = "profile-group-action";
      btnRenameGroup.textContent = isRealGroup ? "Renomear" : "Criar grupo";
      btnRenameGroup.addEventListener("click", (e) => {
        e.stopPropagation();
        beginGroupEdit(sectionEditId, false, isRealGroup ? label : null);
      });

      const btnDeleteGroup = document.createElement("button");
      btnDeleteGroup.className = "profile-group-action delete";
      btnDeleteGroup.textContent = "Excluir";
      btnDeleteGroup.addEventListener("click", async (e) => {
        e.stopPropagation();
        if (isRealGroup) {
          await onDeleteGroup(groupId);
        } else {
          await onDeleteUngroupedProfiles();
        }
      });

      actions.appendChild(btnRenameGroup);
      actions.appendChild(btnDeleteGroup);
      if (isRealGroup) {
        const btnToggleGroup = document.createElement("button");
        btnToggleGroup.className = "profile-group-action profile-group-toggle";
        btnToggleGroup.textContent = isCollapsed ? "+" : "-";
        btnToggleGroup.title = isCollapsed ? "Expandir grupo" : "Recolher grupo";
        btnToggleGroup.setAttribute("aria-label", btnToggleGroup.title);
        btnToggleGroup.addEventListener("click", (e) => {
          e.stopPropagation();
          toggleGroupCollapsed(groupId);
          renderProfileList();
        });
        actions.appendChild(btnToggleGroup);
      }
      header.appendChild(actions);
    }

    const groupList = document.createElement("div");
    groupList.className = "profile-group-list";
    groupList.dataset.groupId = groupId || "";

    if (!isCollapsed) {
      if (groupProfiles.length === 0) {
        const empty = document.createElement("div");
        empty.className = "profile-group-empty";
        empty.textContent = emptyText;
        groupList.appendChild(empty);
      } else {
        groupProfiles.forEach(profile => {
          groupList.appendChild(createProfileCard(profile, groupId));
        });
      }
    }

    groupWrapper.appendChild(header);
    groupWrapper.appendChild(groupList);
    elProfileList.appendChild(groupWrapper);
  };

  const ungroupedProfiles = getUngroupedProfiles();

  if (ungroupedProfiles.length === 0 && profileGroups.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Nenhum perfil criado. Clique em \"+ Novo Perfil\" para comecar.";
    elProfileList.appendChild(empty);
    return;
  }

  ungroupedProfiles.forEach(profile => {
    elProfileList.appendChild(createProfileCard(profile, null));
  });

  profileGroups.forEach(group => {
    const groupProfiles = profiles.filter(profile => profile.groupId === group.id);
    buildGroupSection(group.id, group.label, groupProfiles, "Perfis deste grupo.");
  });
}
function openSubList(profileId) {
  currentProfileId = profileId;
  activeSubProfileId = null;
  const profile = profiles.find(p => p.id === profileId);
  if (!profile) return;

  if (elSubListTitle) elSubListTitle.textContent = profile.label;
  renderSubProfileList(profile);
  showView("sublist");
}

function renderSubProfileList(profile) {
  elSubProfileList.innerHTML = "";
  if (!profile.subProfiles) profile.subProfiles = [];

  if (profile.subProfiles.length === 0) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "Nenhuma variante. Clique em \"+ Nova Variante\" para adicionar.";
    elSubProfileList.appendChild(empty);
    return;
  }

  profile.subProfiles.forEach(sp => {
    const isLocked = isSubProfileLocked(sp);
    const card = document.createElement("div");
    card.className = "subprofile-card"
      + (sp.id === activeSubProfileId ? " active" : "")
      + (isLocked ? " locked" : "");

    const info = document.createElement("div");
    info.className = "subprofile-card-info";

    const nameEl = document.createElement("div");
    nameEl.className = "subprofile-card-name";
    nameEl.textContent = sp.label;

    const details = document.createElement("div");
    details.className = "subprofile-card-details";
    const bgText = sp.bgMode === "transparent" ? "transparente" : "#" + (sp.bgColor || "FFFFFF");
    const resText = (sp.resolutions || []).map(r => `${r.width}x${r.height}`).join(", ");
    details.textContent = `${resText}px | ${bgText}${isLocked ? " | bloqueada" : ""}`;

    info.appendChild(nameEl);
    info.appendChild(details);

    const actions = document.createElement("div");
    actions.className = "subprofile-card-actions";

    const lockBtn = document.createElement("button");
    lockBtn.type = "button";
    lockBtn.className = "subprofile-card-lock" + (isLocked ? " locked" : "");
    lockBtn.title = isLocked ? "Desbloquear variante" : "Bloquear variante";
    lockBtn.textContent = isLocked ? "Bloqueado" : "Desbloqueado";

    const menuBtn = document.createElement("button");
    menuBtn.type = "button";
    menuBtn.className = "profile-card-menu";
    // menuBtn.textContent = "\u2022\u2009\u2022\u2009\u2022";
    menuBtn.title = isLocked ? "Variante bloqueada" : "Editar variante";
    menuBtn.disabled = isLocked;

    lockBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      sp.locked = !isSubProfileLocked(sp);
      saveProfiles(profiles);
      renderSubProfileList(profile);
    });

    menuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      openConfig(currentProfileId, sp.id);
    });

    card.addEventListener("click", (e) => {
      if (actions.contains(e.target)) return;
      activeSubProfileId = sp.id;
      renderSubProfileList(profile);
    });

    card.addEventListener("dblclick", (e) => {
      if (actions.contains(e.target)) return;
      if (isLocked) return;
      activeSubProfileId = sp.id;
      openConfig(currentProfileId, sp.id);
    });

    actions.appendChild(lockBtn);
    actions.appendChild(menuBtn);

    card.appendChild(info);
    card.appendChild(actions);
    elSubProfileList.appendChild(card);
  });
}

// ============================================================
//  SEÇÃO 6 — TELA 3: CONFIG DO SUB-PERFIL
// ============================================================

function openConfig(profileId, subId) {
  currentProfileId = profileId;
  editingSubId = subId;

  const profile = profiles.find(p => p.id === profileId);
  if (!profile) return;
  const sp = profile.subProfiles.find(s => s.id === subId);
  if (!sp) return;

  if (elConfigTitle) elConfigTitle.textContent = sp.label;
  elName.value          = sp.label;
  renderResolutions(sp.resolutions || [{ width: 1000, height: 1000 }]);
  elChkTransparent.checked = (sp.bgMode === "transparent");
  elBgColor.value       = (sp.bgColor || "FFFFFF").toUpperCase();
  elScaleValue.value    = formatScaleValue(sp.scaleValue);
  elDpi.value           = sp.dpi || 72;
  elOffsetX.value       = sp.offsetX || 0;
  elOffsetY.value       = sp.offsetY || 0;

  setActiveAnchor(sp.anchorH || "center", sp.anchorV || "center");
  onBgModeChange();
  updateColorPreview();

  // Camadas ativas = uniao de visibleLayers e productActiveLayers
  const visSet = new Set(parseLayerString(sp.visibleLayers).map(s => s.toUpperCase()));
  const prodSet = new Set(parseLayerString(sp.productActiveLayers || sp.productLayer || "PRODUTO").map(s => s.toUpperCase()));
  const activeSet = new Set([...visSet, ...prodSet]);
  const activeStr = [...activeSet].join(", ");
  renderChips(sp.knownLayers, activeStr);
  renderProductTags(sp.productTags || "");
  if (elNewProductTag) elNewProductTag.value = "";
  hideProductTagSuggestions();
  setConfigLockedState(isSubProfileLocked(sp));

  showView("config");
}

function closeConfigToSubs() {
  setConfigLockedState(false);
  editingSubId = null;
  const profile = profiles.find(p => p.id === currentProfileId);
  if (profile) {
    renderSubProfileList(profile);
    showView("sublist");
  } else {
    showView("list");
    renderProfileList();
  }
}

// ============================================================
//  SEÇÃO 7 — RESOLUÇÕES MÚLTIPLAS
// ============================================================

function createResolutionRow(w, h) {
  const row = document.createElement("div");
  row.className = "resolution-row";

  const inputW = document.createElement("input");
  inputW.type = "number";
  inputW.min = "1";
  inputW.placeholder = "Largura";
  inputW.value = w || "";
  inputW.className = "res-input";

  const separator = document.createElement("span");
  separator.className = "res-separator";
  separator.textContent = "\u00D7";

  const inputH = document.createElement("input");
  inputH.type = "number";
  inputH.min = "1";
  inputH.placeholder = "Altura";
  inputH.value = h || "";
  inputH.className = "res-input";

  const removeBtn = document.createElement("button");
  removeBtn.className = "res-remove";
  // removeBtn.textContent = "\u00D7";
  removeBtn.title = "Remover resolução";
  removeBtn.addEventListener("click", () => {
    if (elResolutionList.children.length > 1) {
      row.remove();
    } else {
      showStatus("Precisa ter pelo menos 1 resolução.", "warning");
    }
  });

  row.appendChild(inputW);
  row.appendChild(separator);
  row.appendChild(inputH);
  row.appendChild(removeBtn);
  return row;
}

function renderResolutions(resolutions) {
  elResolutionList.innerHTML = "";
  resolutions.forEach(r => {
    elResolutionList.appendChild(createResolutionRow(r.width, r.height));
  });
}

function readResolutions() {
  const rows = elResolutionList.querySelectorAll(".resolution-row");
  const resolutions = [];
  rows.forEach(row => {
    const inputs = row.querySelectorAll(".res-input");
    const w = parseInt(inputs[0].value, 10) || 1000;
    const h = parseInt(inputs[1].value, 10) || 1000;
    resolutions.push({ width: w, height: h });
  });
  return resolutions;
}

elBtnAddRes.addEventListener("click", () => {
  elResolutionList.appendChild(createResolutionRow(1000, 1000));
});

// ============================================================
//  SEÇÃO 8 — COR DE FUNDO
// ============================================================

function hexToRgb(hex) {
  const clean = (hex || "").replace(/[^0-9a-fA-F]/g, "");
  if (clean.length !== 6) return null;
  return {
    r: parseInt(clean.substring(0, 2), 16),
    g: parseInt(clean.substring(2, 4), 16),
    b: parseInt(clean.substring(4, 6), 16)
  };
}

function sanitizeHex(val) {
  return (val || "").replace(/[^0-9a-fA-F]/g, "").substring(0, 6).toUpperCase();
}

function onBgModeChange() {
  elBgColorRow.classList.toggle("disabled", elChkTransparent.checked);
}

function updateColorPreview() {
  const hex = sanitizeHex(elBgColor.value);
  const rgb = hexToRgb(hex);
  elColorPreview.style.backgroundColor = rgb ? "#" + hex : "transparent";
}

function onBgColorInput() {
  elBgColor.value = sanitizeHex(elBgColor.value);
  updateColorPreview();
}

elChkTransparent.addEventListener("change", onBgModeChange);
elBgColor.addEventListener("input", onBgColorInput);

elColorPreview.addEventListener("click", async () => {
  if (elViewConfig && elViewConfig.classList.contains("variant-locked")) return;
  if (elChkTransparent.checked) return;
  try {
    const currentHex = sanitizeHex(elBgColor.value) || "FFFFFF";
    const rgb = hexToRgb(currentHex) || { r: 255, g: 255, b: 255 };
    const result = await executeAsModal(async () => {
      const res = await batchPlay([{
        _obj: "showColorPicker",
        color: {
          _obj: "RGBColor",
          red: rgb.r,
          green: rgb.g,
          blue: rgb.b
        }
      }], {});
      return res;
    }, { commandName: "Escolher cor" });
    if (result && result[0] && result[0].RGBFloatColor) {
      const c = result[0].RGBFloatColor;
      const r = Math.round(c.red || 0);
      const g = Math.round(c.grain || 0);
      const b = Math.round(c.blue || 0);
      const hex = ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).toUpperCase();
      elBgColor.value = hex;
      updateColorPreview();
    } else if (result && result[0]) {
      // Log para debug caso a estrutura seja diferente
      console.log("[Resizer] Color picker result:", JSON.stringify(result[0]));
      // Tentar encontrar a cor em qualquer propriedade
      const res = result[0];
      const c = res.color || res.RGBFloatColor || res.RGBColor || null;
      if (c) {
        const r = Math.round(c.red || 0);
        const g = Math.round(c.green || c.grain || 0);
        const b = Math.round(c.blue || 0);
        const hex = ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).toUpperCase();
        elBgColor.value = hex;
        updateColorPreview();
      }
    }
  } catch (e) {
    console.log("[Resizer] Color picker cancelado ou erro:", e);
  }
});

// ============================================================
//  SEÇÃO 9 — GRID DE POSIÇÃO
// ============================================================

function setActiveAnchor(h, v) {
  elAnchorDots.forEach(dot => {
    dot.classList.toggle("active", dot.dataset.h === h && dot.dataset.v === v);
  });
}

function getActiveAnchor() {
  for (const dot of elAnchorDots) {
    if (dot.classList.contains("active")) return { h: dot.dataset.h, v: dot.dataset.v };
  }
  return { h: "center", v: "center" };
}

elAnchorDots.forEach(dot => {
  dot.addEventListener("click", () => {
    setActiveAnchor(dot.dataset.h, dot.dataset.v);
  });
});

// ============================================================
//  SEÇÃO 10 — INPUTS
// ============================================================

function normalizeScaleInputForTyping(value) {
  const raw = (value || "").toString().replace(/[^0-9.,]/g, "");
  let result = "";
  let hasSeparator = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch >= "0" && ch <= "9") {
      result += ch;
      continue;
    }
    if ((ch === "." || ch === ",") && !hasSeparator) {
      result += ch;
      hasSeparator = true;
    }
  }
  return result;
}

function parseScaleValue(rawValue, fallback = 100) {
  if (typeof rawValue === "number") {
    if (Number.isFinite(rawValue) && rawValue > 0) return rawValue;
    return fallback;
  }

  const normalized = (rawValue || "")
    .toString()
    .trim()
    .replace(/%/g, "")
    .replace(/\s+/g, "")
    .replace(",", ".");

  if (!normalized) return fallback;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function formatScaleValue(value) {
  const parsed = parseScaleValue(value, 100);
  return String(Math.round(parsed * 100) / 100)
    .replace(/\.0+$/, "")
    .replace(/(\.\d*?)0+$/, "$1");
}

elScaleValue.addEventListener("input", () => {
  elScaleValue.value = normalizeScaleInputForTyping(elScaleValue.value);
});
elScaleValue.addEventListener("blur", () => {
  elScaleValue.value = formatScaleValue(elScaleValue.value);
});

// ============================================================
//  SEÇÃO 11 — CHIPS (Camadas)
// ============================================================

function parseLayerString(str) {
  if (!str) return [];
  return str.split(",").map(s => s.trim()).filter(s => s.length > 0);
}

function normalizeLayerValue(value) {
  return (value || "")
    .toString()
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleUpperCase("pt-BR");
}

function normalizeLayerInputValue(value) {
  return (value || "")
    .toString()
    .replace(/[\r\n\t]/g, " ")
    .toLocaleUpperCase("pt-BR");
}

function createChipElement(name, active) {
  const normalizedName = normalizeLayerValue(name);
  if (!normalizedName) return null;

  const chip = document.createElement("span");
  chip.dataset.layer = normalizedName;
  chip.dataset.active = active ? "true" : "false";
  chip.className = active ? "chip active" : "chip inactive";

  const label = document.createElement("span");
  label.className = "chip-label";
  label.textContent = normalizedName;

  const removeBtn = document.createElement("button");
  removeBtn.className = "chip-remove";
  // removeBtn.textContent = "x";
  removeBtn.title = "Remover " + normalizedName;
  removeBtn.setAttribute("aria-label", "Remover " + normalizedName);

  // Clique no chip: toggle ativo/inativo
  chip.addEventListener("click", (e) => {
    if (e.target === removeBtn) return;
    const newActive = chip.dataset.active !== "true";
    chip.dataset.active = newActive ? "true" : "false";
    chip.className = newActive ? "chip active" : "chip inactive";
  });

  removeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    chip.remove();
  });

  chip.appendChild(label);
  chip.appendChild(removeBtn);
  return chip;
}

function renderChips(knownStr, activeStr) {
  elChipContainer.innerHTML = "";
  const known  = parseLayerString(knownStr).map(normalizeLayerValue).filter(Boolean);
  const active = new Set(parseLayerString(activeStr).map(normalizeLayerValue).filter(Boolean));
  const seen = new Set();
  known.forEach(name => {
    if (seen.has(name)) return;
    seen.add(name);
    const chip = createChipElement(name, active.has(name));
    if (chip) elChipContainer.appendChild(chip);
  });
}

function readChips() {
  const chips = elChipContainer.querySelectorAll(".chip");
  const known = [], activeLayers = [];
  chips.forEach(chip => {
    const layerName = normalizeLayerValue(chip.dataset.layer || "");
    if (!layerName) return;
    known.push(layerName);
    if (chip.dataset.active === "true") activeLayers.push(layerName);
  });
  return { known, visible: activeLayers, productLayers: activeLayers };
}

function addNewChip() {
  const name = normalizeLayerValue(elNewLayer.value);
  if (!name) return;
  const existing = elChipContainer.querySelectorAll(".chip");
  for (const chip of existing) {
    if (normalizeLayerValue(chip.dataset.layer || "") === name) {
      showStatus(`Camada "${name}" já existe.`, "warning");
      elNewLayer.value = "";
      return;
    }
  }
  const newChip = createChipElement(name, true);
  if (newChip) elChipContainer.appendChild(newChip);
  elNewLayer.value = "";
}

elNewLayer.addEventListener("input", () => {
  elNewLayer.value = normalizeLayerInputValue(elNewLayer.value);
});
elBtnAddLayer.addEventListener("click", addNewChip);
elNewLayer.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); addNewChip(); }
});
if (elBtnClearLayers) {
  elBtnClearLayers.addEventListener("click", () => { elChipContainer.innerHTML = ""; });
}

// Tags do produto: estrutura separada da lista de camadas.
function parseProductTagString(str) {
  if (!str) return [];
  return str.split(",").map(s => s.trim()).filter(s => s.length > 0);
}

function normalizeProductTagWhitespace(value, trimEdges) {
  const raw = (value || "")
    .toString()
    .replace(/[\r\n\t]/g, " ");
  const compact = raw.replace(/ {2,}/g, " ");
  return trimEdges ? compact.trim() : compact;
}

function normalizeProductTagValue(value) {
  return normalizeProductTagWhitespace(value, true).toLocaleUpperCase("pt-BR");
}

function normalizeProductTagInputValue(value) {
  return normalizeProductTagWhitespace(value, false).toLocaleUpperCase("pt-BR");
}

function getProductTagsFromOtherVariants() {
  const tags = [];
  const seen = new Set();

  profiles.forEach((profile) => {
    const subList = Array.isArray(profile.subProfiles) ? profile.subProfiles : [];
    subList.forEach((sp) => {
      const isCurrentVariant = profile.id === currentProfileId && sp.id === editingSubId;
      if (isCurrentVariant) return;

      parseProductTagString(sp.productTags || "").forEach((rawTag) => {
        const normalizedTag = normalizeProductTagValue(rawTag);
        if (!normalizedTag) return;
        const key = normalizedTag.toLocaleLowerCase("pt-BR");
        if (seen.has(key)) return;
        seen.add(key);
        tags.push(normalizedTag);
      });
    });
  });

  return tags.sort((a, b) => a.localeCompare(b, "pt-BR", { sensitivity: "base" }));
}

function hideProductTagSuggestions() {
  productTagSuggestionItems = [];
  productTagSuggestionIndex = -1;
  if (!elProductTagSuggestions) return;
  elProductTagSuggestions.style.display = "none";
  elProductTagSuggestions.innerHTML = "";
}

function resolveProductTagSuggestionFromEvent(e) {
  if (!elProductTagSuggestions) return "";

  const rawTarget = e ? e.target : null;
  const targetEl = rawTarget && rawTarget.nodeType === 1
    ? rawTarget
    : (rawTarget && rawTarget.parentElement ? rawTarget.parentElement : null);
  const directButton = targetEl && typeof targetEl.closest === "function"
    ? targetEl.closest(".product-tag-suggestion")
    : null;
  if (directButton && directButton.dataset && directButton.dataset.tag) {
    return directButton.dataset.tag;
  }

  // Fallback: quando o host reporta clique no container/borda da lista,
  // escolhe a sugestao visualmente mais proxima no eixo vertical.
  if (!e || typeof e.clientY !== "number") return "";
  const containerRect = elProductTagSuggestions.getBoundingClientRect();
  if (!containerRect || containerRect.height <= 0) return "";
  if (e.clientY < containerRect.top || e.clientY > containerRect.bottom) return "";

  const buttons = Array.from(
    elProductTagSuggestions.querySelectorAll(".product-tag-suggestion")
  );
  if (buttons.length === 0) return "";

  let closestButton = null;
  let closestDistance = Number.POSITIVE_INFINITY;
  buttons.forEach((btn) => {
    const rect = btn.getBoundingClientRect();
    const centerY = rect.top + (rect.height / 2);
    const distance = Math.abs(e.clientY - centerY);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestButton = btn;
    }
  });

  return closestButton && closestButton.dataset
    ? (closestButton.dataset.tag || "")
    : "";
}

function onProductTagSuggestionPointerEvent(e) {
  if (!elProductTagSuggestions || elProductTagSuggestions.style.display === "none") return;
  if (typeof e.button === "number" && e.button !== 0) return;
  const tagValue = resolveProductTagSuggestionFromEvent(e);
  if (!tagValue) return;
  e.preventDefault();
  e.stopPropagation();
  applyProductTagSuggestion(tagValue);
}

function renderProductTagSuggestions() {
  if (!elProductTagSuggestions) return;
  elProductTagSuggestions.innerHTML = "";

  if (productTagSuggestionItems.length === 0) {
    elProductTagSuggestions.style.display = "none";
    return;
  }

  productTagSuggestionItems.forEach((tag, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = idx === productTagSuggestionIndex
      ? "product-tag-suggestion active"
      : "product-tag-suggestion";
    btn.dataset.tag = tag;
    btn.textContent = tag;
    elProductTagSuggestions.appendChild(btn);
  });

  elProductTagSuggestions.style.display = "block";
}

function buildProductTagSuggestionItems(rawInput) {
  const query = normalizeProductTagValue(rawInput);
  if (!query) return [];

  const queryKey = query.toLocaleLowerCase("pt-BR");
  const currentTags = new Set(
    readProductTags().map(tag => tag.toLocaleLowerCase("pt-BR"))
  );

  return getProductTagsFromOtherVariants()
    .filter((tag) => !currentTags.has(tag.toLocaleLowerCase("pt-BR")))
    .filter((tag) => tag.toLocaleLowerCase("pt-BR").includes(queryKey))
    .slice(0, 10);
}

function updateProductTagSuggestions() {
  if (!elNewProductTag) return;
  productTagSuggestionItems = buildProductTagSuggestionItems(elNewProductTag.value);
  productTagSuggestionIndex = -1;
  renderProductTagSuggestions();
}

function selectProductTagSuggestionByIndex(nextIndex) {
  const total = productTagSuggestionItems.length;
  if (total === 0) return;
  const normalized = ((nextIndex % total) + total) % total;
  productTagSuggestionIndex = normalized;
  renderProductTagSuggestions();
}

function applyProductTagSuggestion(tagValue) {
  if (!elNewProductTag) return;
  const normalizedTag = normalizeProductTagValue(tagValue);
  if (!normalizedTag) return;
  elNewProductTag.value = normalizedTag;
  addNewProductTag();
  elNewProductTag.focus();
}

function createProductTagChipElement(tagName) {
  const chip = document.createElement("span");
  chip.dataset.tag = tagName;
  chip.className = "chip active";

  const label = document.createElement("span");
  label.className = "chip-label";
  label.textContent = tagName;

  const removeBtn = document.createElement("button");
  removeBtn.className = "chip-remove";
  removeBtn.title = "Remover tag " + tagName;
  removeBtn.setAttribute("aria-label", "Remover tag " + tagName);

  removeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    chip.remove();
    updateProductTagSuggestions();
  });

  chip.appendChild(label);
  chip.appendChild(removeBtn);
  return chip;
}

function renderProductTags(tagsStr) {
  if (!elProductTagContainer) return;
  elProductTagContainer.innerHTML = "";
  const tags = parseProductTagString(tagsStr);
  tags.forEach(tag => {
    const normalizedTag = normalizeProductTagValue(tag);
    if (!normalizedTag) return;
    elProductTagContainer.appendChild(createProductTagChipElement(normalizedTag));
  });
}

function readProductTags() {
  if (!elProductTagContainer) return [];
  const chips = elProductTagContainer.querySelectorAll(".chip");
  const tags = [];
  chips.forEach(chip => {
    const tagValue = normalizeProductTagValue(chip.dataset.tag || "");
    if (!tagValue) return;
    const exists = tags.some(tag => tag.toLocaleLowerCase("pt-BR") === tagValue.toLocaleLowerCase("pt-BR"));
    if (!exists) tags.push(tagValue);
  });
  return tags;
}

function addNewProductTag() {
  if (!elProductTagContainer || !elNewProductTag) return;
  const newTag = normalizeProductTagValue(elNewProductTag.value);
  if (!newTag) return;

  const existingTags = readProductTags();
  const alreadyExists = existingTags.some(tag => tag.toLocaleLowerCase("pt-BR") === newTag.toLocaleLowerCase("pt-BR"));
  if (alreadyExists) {
    showStatus(`Tag "${newTag}" ja existe.`, "warning");
    elNewProductTag.value = "";
    hideProductTagSuggestions();
    return;
  }

  elProductTagContainer.appendChild(createProductTagChipElement(newTag));
  elNewProductTag.value = "";
  hideProductTagSuggestions();
}

if (elBtnAddProductTag) {
  elBtnAddProductTag.addEventListener("click", addNewProductTag);
}
if (elNewProductTag) {
  elNewProductTag.addEventListener("input", () => {
    elNewProductTag.value = normalizeProductTagInputValue(elNewProductTag.value);
    updateProductTagSuggestions();
  });
  elNewProductTag.addEventListener("focus", () => {
    updateProductTagSuggestions();
  });
  elNewProductTag.addEventListener("blur", () => {
    setTimeout(() => {
      if (document.activeElement === elNewProductTag) return;
      if (elProductTagSuggestions && document.activeElement && elProductTagSuggestions.contains(document.activeElement)) {
        return;
      }
      hideProductTagSuggestions();
    }, 120);
  });
  elNewProductTag.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      if (productTagSuggestionItems.length === 0) return;
      e.preventDefault();
      const next = productTagSuggestionIndex < 0 ? 0 : productTagSuggestionIndex + 1;
      selectProductTagSuggestionByIndex(next);
      return;
    }
    if (e.key === "ArrowUp") {
      if (productTagSuggestionItems.length === 0) return;
      e.preventDefault();
      const next = productTagSuggestionIndex < 0
        ? productTagSuggestionItems.length - 1
        : productTagSuggestionIndex - 1;
      selectProductTagSuggestionByIndex(next);
      return;
    }
    if (e.key === "Escape") {
      hideProductTagSuggestions();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (productTagSuggestionIndex >= 0 && productTagSuggestionItems[productTagSuggestionIndex]) {
        applyProductTagSuggestion(productTagSuggestionItems[productTagSuggestionIndex]);
        return;
      }
      addNewProductTag();
    }
  });
}
if (elProductTagSuggestions) {
  // Delegacao para capturar cliques em toda a linha da sugestao no UXP.
  elProductTagSuggestions.addEventListener("mousedown", onProductTagSuggestionPointerEvent);
  elProductTagSuggestions.addEventListener("click", onProductTagSuggestionPointerEvent);
}

// ============================================================
//  SEÇÃO 12 — CRUD
// ============================================================

// --- Salvar sub-perfil ---
function onSaveSub() {
  if (!currentProfileId || !editingSubId) return;
  const profile = profiles.find(p => p.id === currentProfileId);
  if (!profile) return;
  const sp = profile.subProfiles.find(s => s.id === editingSubId);
  if (!sp) return;
  if (isSubProfileLocked(sp)) {
    return;
  }

  const { known, visible, productLayers } = readChips();
  const productTags = readProductTags();
  const anchor = getActiveAnchor();

  sp.label                = elName.value.trim() || "Sem nome";
  sp.resolutions          = readResolutions();
  delete sp.width;
  delete sp.height;
  sp.padding              = 0;
  sp.bgMode               = elChkTransparent.checked ? "transparent" : "solid";
  sp.bgColor              = sanitizeHex(elBgColor.value) || "FFFFFF";
  sp.productKnownLayers   = known.join(", ");
  sp.productActiveLayers  = productLayers.join(", ");
  delete sp.productLayer;
  sp.scaleMode            = "manual";
  sp.scaleValue           = parseScaleValue(elScaleValue.value, 100);
  sp.dpi                  = parseInt(elDpi.value, 10) || 72;
  sp.anchorH              = anchor.h;
  sp.anchorV              = anchor.v;
  sp.offsetX              = parseInt(elOffsetX.value, 10) || 0;
  sp.offsetY              = parseInt(elOffsetY.value, 10) || 0;
  sp.knownLayers          = known.join(", ");
  sp.visibleLayers        = visible.join(", ");
  sp.productTags          = productTags.join(", ");

  saveProfiles(profiles);
  showStatus(`"${sp.label}" salvo com sucesso.`, "success");
  closeConfigToSubs();
}

function askDeleteConfirmation(message) {
  if (!elConfirmOverlay || !elConfirmMessage || !elBtnConfirmCancel || !elBtnConfirmDelete) {
    return Promise.resolve(true);
  }
  elConfirmMessage.textContent = message;
  document.body.classList.add("confirm-open");
  elConfirmOverlay.style.display = "flex";
  return new Promise((resolve) => {
    confirmResolver = resolve;
  });
}

function resolveDeleteConfirmation(confirmed) {
  if (elConfirmOverlay) elConfirmOverlay.style.display = "none";
  document.body.classList.remove("confirm-open");
  if (confirmResolver) {
    const resolver = confirmResolver;
    confirmResolver = null;
    resolver(confirmed);
  }
}

// --- Excluir sub-perfil ---
async function onDeleteSub() {
  if (!currentProfileId || !editingSubId) return;
  const profile = profiles.find(p => p.id === currentProfileId);
  if (!profile) return;

  const idx = profile.subProfiles.findIndex(s => s.id === editingSubId);
  if (idx === -1) return;
  const name = profile.subProfiles[idx].label;
  const confirmed = await askDeleteConfirmation(`Deseja excluir a variante "${name}"?`);
  if (!confirmed) return;
  profile.subProfiles.splice(idx, 1);
  saveProfiles(profiles);
  showStatus(`"${name}" excluído.`, "success");
  closeConfigToSubs();
}

// --- Novo sub-perfil ---
function onNewSub() {
  if (!currentProfileId) return;
  const profile = profiles.find(p => p.id === currentProfileId);
  if (!profile) return;

  const sp = defaultSubProfile("Nova Variante");
  profile.subProfiles.push(sp);
  saveProfiles(profiles);
  openConfig(currentProfileId, sp.id);
  showStatus("Nova variante criada. Edite e clique em Salvar.", "success");
}

// --- Novo grupo ---
function onNewGroup() {
  if (creatingGroupId) {
    showStatus("Finalize o nome do novo grupo antes de criar outro.", "warning");
    focusGroupEditInput();
    return;
  }
  if (editingGroupId && !creatingGroupId) {
    showStatus("Salve ou cancele a edicao atual do grupo antes de criar outro.", "warning");
    focusGroupEditInput();
    return;
  }

  ensureGroupStateSync();
  const newGroup = {
    id: generateGroupId(),
    label: getNextGroupLabel()
  };
  profileGroups.push(newGroup);
  activeGroupId = newGroup.id;
  saveProfileGroups(profileGroups);
  beginGroupEdit(newGroup.id, true, "");
  showStatus("Digite um nome para o novo grupo.", "warning");
}

// --- Novo perfil ---
function onNewProfile(groupIdOverride = null) {
  ensureGroupStateSync();
  const targetGroupId = (groupIdOverride && getGroupById(groupIdOverride)) ? groupIdOverride : null;

  const np = {
    id: generateId(),
    label: "Novo Perfil",
    groupId: targetGroupId,
    subProfiles: [defaultSubProfile("Padrao")]
  };

  insertProfileIntoGroup(np, targetGroupId);
  saveProfiles(profiles);
  activeProfileId = np.id;
  activeGroupId = targetGroupId;
  renderProfileList();
  openSubList(np.id);
  showStatus("Novo perfil criado.", "warning");
}

// --- Renomear perfil ---
function onRenameProfile() {
  if (!currentProfileId) return;
  const profile = profiles.find(p => p.id === currentProfileId);
  if (!profile) return;

  // Substituir o titulo por um input inline (ou inserir no topo, ao lado do botao voltar, se nao houver titulo)
  const headerTitle = elSubListTitle;
  const subHeader = document.querySelector("#viewSubList .config-header");
  const backBtn = subHeader ? subHeader.querySelector("#btnBackToList") : null;
  const anchor = (headerTitle && headerTitle.parentElement)
    ? headerTitle
    : (backBtn || elBtnRenameProfile);
  const parent = anchor ? anchor.parentElement : (subHeader || null);
  if (!parent) return;

  const existingEditor = document.querySelector("#viewSubList .rename-inline");
  if (existingEditor) return;

  const container = document.createElement("div");
  container.className = "rename-inline";

  const input = document.createElement("input");
  input.type = "text";
  input.value = profile.label;
  input.style.fontSize = "13px";

  const btnOk = document.createElement("button");
  btnOk.className = "btn btn-primary";
  btnOk.textContent = "OK";

  function doRename() {
    const newName = input.value.trim();
    if (newName) {
      profile.label = newName;
      saveProfiles(profiles);
    }
    if (headerTitle && headerTitle.parentElement) {
      container.replaceWith(headerTitle);
      headerTitle.textContent = profile.label;
    } else {
      container.remove();
    }
    renderProfileList();
  }

  btnOk.addEventListener("click", doRename);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); doRename(); }
    if (e.key === "Escape") {
      if (headerTitle && headerTitle.parentElement) {
        container.replaceWith(headerTitle);
      } else {
        container.remove();
      }
    }
  });

  container.appendChild(input);
  container.appendChild(btnOk);
  if (headerTitle && headerTitle.parentElement) {
    headerTitle.replaceWith(container);
  } else if (backBtn && backBtn.parentElement === parent) {
    parent.insertBefore(container, backBtn.nextSibling);
  } else {
    parent.insertBefore(container, anchor);
  }
  input.focus();
  input.select();
}

// --- Excluir perfil ---
async function onDeleteProfile() {
  if (!currentProfileId) return;
  const idx = profiles.findIndex(p => p.id === currentProfileId);
  if (idx === -1) return;
  const name = profiles[idx].label;
  const confirmed = await askDeleteConfirmation(`Deseja excluir o perfil "${name}" e suas variantes?`);
  if (!confirmed) return;
  profiles.splice(idx, 1);
  saveProfiles(profiles);

  if (activeProfileId === currentProfileId) {
    activeProfileId = profiles.length > 0 ? profiles[0].id : null;
    if (activeProfileId) {
      const activeProfile = profiles.find(p => p.id === activeProfileId);
      if (activeProfile && activeProfile.groupId && getGroupById(activeProfile.groupId)) {
        activeGroupId = activeProfile.groupId;
      } else {
        activeGroupId = null;
      }
    }
  }
  currentProfileId = null;
  showStatus(`Perfil "${name}" excluído.`, "success");
  showView("list");
  renderProfileList();
}

// Event listeners
elBtnSave.addEventListener("click", onSaveSub);
elBtnDeleteSub.addEventListener("click", onDeleteSub);
elBtnNewSub.addEventListener("click", onNewSub);
if (elBtnNewGroup) elBtnNewGroup.addEventListener("click", onNewGroup);
if (elBtnNewGroupTop) elBtnNewGroupTop.addEventListener("click", onNewGroup);
elBtnNewProfile.addEventListener("click", onNewProfile);
elBtnRenameProfile.addEventListener("click", onRenameProfile);
elBtnDeleteProfile.addEventListener("click", onDeleteProfile);
elBtnBackToList.addEventListener("click", () => {
  currentProfileId = null;
  showView("list");
  renderProfileList();
});
elBtnBackToSubs.addEventListener("click", closeConfigToSubs);

// ============================================================
//  SEÇÃO 13 — FUNÇÕES AUXILIARES (Photoshop)
// ============================================================

function renderProcessingProgress() {
  const safeTotal = Number.isFinite(processingProgressTotal) ? Math.max(0, processingProgressTotal) : 0;
  const safeDone = Number.isFinite(processingProgressDone) ? Math.max(0, processingProgressDone) : 0;
  const percent = safeTotal > 0
    ? Math.round((Math.min(safeDone, safeTotal) / safeTotal) * 100)
    : 0;

  if (elProcessingSpinnerRing) {
    if (!processingRingCircumference) {
      const radius = Number(elProcessingSpinnerRing.getAttribute("r")) || 0;
      processingRingCircumference = 2 * Math.PI * radius;
      elProcessingSpinnerRing.setAttribute("stroke-dasharray", String(processingRingCircumference));
    }
    const clampedPercent = Math.max(0, Math.min(100, percent));
    const dashOffset = processingRingCircumference * (1 - clampedPercent / 100);
    elProcessingSpinnerRing.setAttribute("stroke-dashoffset", String(dashOffset));
  }
  if (elProcessingSpinnerValue) {
    elProcessingSpinnerValue.textContent = `${percent}%`;
  }
}

function resetProcessingProgress(totalSteps = 0) {
  processingProgressTotal = Math.max(0, Number(totalSteps) || 0);
  processingProgressDone = 0;
  renderProcessingProgress();
}

function advanceProcessingProgress(step = 1) {
  const safeStep = Math.max(0, Number(step) || 0);
  if (safeStep === 0) return;
  processingProgressDone = Math.min(
    processingProgressTotal,
    processingProgressDone + safeStep
  );
  renderProcessingProgress();
}

function completeProcessingProgress() {
  processingProgressDone = processingProgressTotal;
  renderProcessingProgress();
}

function countTotalExportUnits(selections) {
  if (!Array.isArray(selections) || selections.length === 0) return 0;
  let total = 0;
  selections.forEach((item) => {
    const subList = Array.isArray(item && item.subList) ? item.subList : [];
    subList.forEach((sp) => {
      const resolutions = Array.isArray(sp && sp.resolutions) && sp.resolutions.length > 0
        ? sp.resolutions
        : [{ width: sp && sp.width || 1000, height: sp && sp.height || 1000 }];
      total += resolutions.length;
    });
  });
  return total;
}

function showProcessingOverlay(initialMessage, totalSteps = 0) {
  isProcessingExport = true;
  document.body.classList.add("processing-open");
  resetProcessingProgress(totalSteps);
  if (!elProcessingOverlay) return;
  if (elProcessingOverlayText) {
    elProcessingOverlayText.textContent = initialMessage || "Processando exportacao...";
  }
  elProcessingOverlay.style.display = "flex";
}

function hideProcessingOverlay() {
  isProcessingExport = false;
  document.body.classList.remove("processing-open");
  resetProcessingProgress(0);
  if (!elProcessingOverlay) return;
  elProcessingOverlay.style.display = "none";
}

function waitForUiRender() {
  return new Promise(resolve => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => resolve());
      return;
    }
    setTimeout(resolve, 0);
  });
}

function showStatus(msg, type) {
  if (statusTimeoutId) {
    clearTimeout(statusTimeoutId);
    statusTimeoutId = null;
  }
  elStatus.textContent = msg;
  elStatus.className = "status " + type;
  if (isProcessingExport && elProcessingOverlayText) {
    elProcessingOverlayText.textContent = msg;
  }
  statusTimeoutId = setTimeout(() => {
    elStatus.className = "status";
    elStatus.textContent = "";
    statusTimeoutId = null;
  }, STATUS_VISIBLE_MS);
}

function renderFooterVersion() {
  if (!elStatusVersion) return;
  elStatusVersion.textContent = `v${PROJECT_VERSION}`;
  elStatusVersion.classList.add("show");
}

function findLayerDeep(doc, name) {
  const target = name.toUpperCase();
  function search(layers) {
    for (const layer of layers) {
      if (layer.name.toUpperCase() === target) return layer;
      if (layer.layers && layer.layers.length > 0) {
        const found = search(layer.layers);
        if (found) return found;
      }
    }
    return null;
  }
  return search(doc.layers);
}

async function selectLayer(layer) {
  await batchPlay([{
    _obj: "select",
    _target: [{ _ref: "layer", _id: layer.id }],
    makeVisible: false
  }], {});
}

// ============================================================
//  SEÇÃO 14 — PASSOS DO PROCESSAMENTO
// ============================================================

async function stepResizeCanvas(doc, data) {
  const currentW = doc.width, currentH = doc.height;
  const targetW = data.width, targetH = data.height;

  const scaleW = targetW / currentW;
  const scaleH = targetH / currentH;
  const scaleFit = Math.min(scaleW, scaleH);
  if (scaleFit < 1) {
    const sizeDesc = {
      _obj: "imageSize",
      scaleStyles: true,
      constrainProportions: true,
      interfaceIconFrameDimmed: { _enum: "interpolationType", _value: "bicubicAutomatic" }
    };
    if (scaleW <= scaleH) {
      sizeDesc.width = { _unit: "pixelsUnit", _value: Math.round(currentW * scaleFit) };
    } else {
      sizeDesc.height = { _unit: "pixelsUnit", _value: Math.round(currentH * scaleFit) };
    }
    await batchPlay([sizeDesc], {});
  }

  await batchPlay([{
    _obj: "canvasSize",
    width:  { _unit: "pixelsUnit", _value: targetW },
    height: { _unit: "pixelsUnit", _value: targetH },
    horizontal: { _enum: "horizontalLocation", _value: "center" },
    vertical:   { _enum: "verticalLocation",   _value: "center" },
    canvasExtensionColorType: { _enum: "canvasExtensionColorType", _value: "white" }
  }], {});
}

async function stepManageVisibility(doc, data) {
  const visibleSet = new Set(data.visibleLayers.map(n => n.toUpperCase()));
  // Copiar para array fixo — evita problemas com colecao viva do PS
  const layers = Array.from(doc.layers);
  for (const layer of layers) {
    const nameUpper = layer.name.toUpperCase();
    if (nameUpper === "SOLID BG") continue;
    layer.visible = visibleSet.has(nameUpper);
  }
}

async function stepBackground(doc, data) {
  let existing = findLayerDeep(doc, "Solid BG") || findLayerDeep(doc, "Solid White BG");

  if (data.bgMode === "transparent") {
    if (existing) existing.visible = false;
    return;
  }

  const rgb = hexToRgb(data.bgColor) || { r: 255, g: 255, b: 255 };

  if (existing) {
    await selectLayer(existing);
    await batchPlay([{ _obj: "delete", _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }] }], {});
  }

  await batchPlay([{
    _obj: "make", _target: [{ _ref: "contentLayer" }],
    using: { _obj: "contentLayer", type: { _obj: "solidColorLayer",
      color: { _obj: "RGBColor", red: rgb.r, grain: rgb.g, blue: rgb.b }
    }}
  }], {});

  doc.activeLayers[0].name = "Solid BG";

  await batchPlay([{
    _obj: "move",
    _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }],
    to: { _ref: "layer", _index: 0 }, adjustment: false
  }], {});
}

async function batchScale(scalePct) {
  await batchPlay([{
    _obj: "transform",
    _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }],
    freeTransformCenterState: { _enum: "quadCenterState", _value: "QCSAverage" },
    offset: { _obj: "offset", horizontal: { _unit: "pixelsUnit", _value: 0 }, vertical: { _unit: "pixelsUnit", _value: 0 } },
    width:  { _unit: "percentUnit", _value: scalePct },
    height: { _unit: "percentUnit", _value: scalePct },
    linked: true,
    interfaceIconFrameDimmed: { _enum: "interpolationType", _value: "bicubicAutomatic" }
  }], {});
}

async function batchMove(dx, dy) {
  await batchPlay([{
    _obj: "move",
    _target: [{ _ref: "layer", _enum: "ordinal", _value: "targetEnum" }],
    to: { _obj: "offset", horizontal: { _unit: "pixelsUnit", _value: dx }, vertical: { _unit: "pixelsUnit", _value: dy } }
  }], {});
}

async function stepFitAndCenter(doc, data) {
  const layerNames = data.productLayers || ["PRODUTO"];
  if (layerNames.length === 0) {
    throw new Error("Nenhuma camada do produto configurada.");
  }

  // Encontrar todas as camadas do produto
  const foundLayers = [];
  for (const name of layerNames) {
    const layer = findLayerDeep(doc, name);
    if (layer) foundLayers.push(layer);
    else console.warn(`[Exporter] Camada "${name}" nao encontrada, pulando.`);
  }
  if (foundLayers.length === 0) {
    const names = doc.layers.map(l => l.name).join(", ");
    throw new Error(`Nenhuma camada do produto encontrada. Camadas disponiveis: ${names}`);
  }

  function measureCombinedBounds(layers) {
    let minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity;
    for (const layer of layers) {
      const b = layer.bounds;
      if (b.left < minL) minL = b.left;
      if (b.top < minT) minT = b.top;
      if (b.right > maxR) maxR = b.right;
      if (b.bottom > maxB) maxB = b.bottom;
    }
    return { minL, minT, maxR, maxB, width: maxR - minL, height: maxB - minT };
  }

  // Heuristica: camadas de efeito costumam inflar bounds e reduzir escala aparente.
  // Se houver camadas principais alem dos efeitos, usamos so elas para fit/posicao.
  const effectLayerPattern = /(REFLEXO|REFLECTION|SOMBRA|SHADOW|GLOW|BRILHO)/i;
  const referenceLayers = foundLayers.filter(layer => !effectLayerPattern.test((layer.name || "").toUpperCase()));
  const layersForBounds = referenceLayers.length > 0 ? referenceLayers : foundLayers;
  if (layersForBounds.length !== foundLayers.length) {
    console.log("[Exporter] Escala/posicao usando camadas principais:", layersForBounds.map(l => l.name).join(", "));
  }

  // Selecionar todas as camadas juntas para transformar o conjunto completo
  await selectLayer(foundLayers[0]);
  for (let i = 1; i < foundLayers.length; i++) {
    await batchPlay([{
      _obj: "select",
      _target: [{ _ref: "layer", _id: foundLayers[i].id }],
      selectionModifier: { _enum: "selectionModifierType", _value: "addToSelection" },
      makeVisible: false
    }], {});
  }

  // Calcular bounds das camadas de referencia para definir fit.
  const initialBounds = measureCombinedBounds(layersForBounds);
  const prodW = initialBounds.width;
  const prodH = initialBounds.height;
  if (prodW <= 0 || prodH <= 0) throw new Error("Camadas do produto tem dimensoes invalidas (0px).");

  console.log("[Exporter] PRODUTO bounds combinados:", prodW, "x", prodH);

  const pad = data.padding || 0;
  const safeL = doc.width * pad;
  const safeT = doc.height * pad;
  const safeW = doc.width * (1 - 2 * pad);
  const safeH = doc.height * (1 - 2 * pad);

  // Escala manual da variante (campo "Escala do Produto").
  // 100 = sem alterar, 105 = +5%, 95 = -5%.
  const scaleValue = parseScaleValue(data.scaleValue, 100);
  const scaleFactor = scaleValue / 100;
  const scalePct = scaleValue;
  const expectedW = prodW * scaleFactor;
  const expectedH = prodH * scaleFactor;

  let targetCX, targetCY;
  if (data.anchorH === "left")        targetCX = safeL + expectedW / 2;
  else if (data.anchorH === "right")  targetCX = safeL + safeW - expectedW / 2;
  else                                targetCX = doc.width / 2;

  if (data.anchorV === "top")         targetCY = safeT + expectedH / 2;
  else if (data.anchorV === "bottom") targetCY = safeT + safeH - expectedH / 2;
  else                                targetCY = doc.height / 2;

  targetCX += data.offsetX;
  targetCY += data.offsetY;

  // Aplicar escala antes do reposicionamento
  if (Math.abs(scalePct - 100) > 0.001) {
    await batchScale(scalePct);
  }

  // Recalcular bounds para posicionar
  let newBounds = measureCombinedBounds(layersForBounds);
  let nMinL = newBounds.minL;
  let nMinT = newBounds.minT;
  let nMaxR = newBounds.maxR;
  let nMaxB = newBounds.maxB;

  // Posicionar com base nas camadas de referencia
  const curCX = (nMinL + nMaxR) / 2;
  const curCY = (nMinT + nMaxB) / 2;
  const deltaX = targetCX - curCX;
  const deltaY = targetCY - curCY;

  if (Math.abs(deltaX) > 0.5 || Math.abs(deltaY) > 0.5) {
    await batchMove(deltaX, deltaY);
  }

  console.log("[Exporter] RESULTADO:",
    Math.round(nMaxR - nMinL), "x", Math.round(nMaxB - nMinT),
    "at", Math.round(nMinL), Math.round(nMinT));
}
// ============================================================
//  SEÇÃO 15 — PROCESSAR IMAGEM (com overlay de checkboxes)
// ============================================================

async function processSingleSubProfile(spData, label, stepLabel) {
  await executeAsModal(async (context) => {
    const doc = app.activeDocument;
    const hostControl = context.hostControl;
    const sid = await hostControl.suspendHistory({
      documentID: doc.id, name: `Resizer: ${label}`
    });

    try {
      showStatus(`${stepLabel} Redimensionando...`, "working");
      await stepResizeCanvas(doc, spData);

      showStatus(`${stepLabel} Ajustando camadas...`, "working");
      await stepManageVisibility(doc, spData);

      showStatus(`${stepLabel} Configurando fundo...`, "working");
      await stepBackground(doc, spData);

      showStatus(`${stepLabel} Posicionando produto...`, "working");
      await stepFitAndCenter(doc, spData);
    } finally {
      await hostControl.resumeHistory(sid);
    }
  }, { commandName: "Resizer" });
}

function buildSubProfileData(sp, resolution) {
  return {
    label:      sp.label,
    width:      resolution.width,
    height:     resolution.height,
    dpi:        sp.dpi || 72,
    padding:    sp.padding || 0,
    bgMode:     sp.bgMode,
    bgColor:    sp.bgColor || "FFFFFF",
    productLayers: parseLayerString(sp.productActiveLayers || sp.productLayer || "PRODUTO"),
    scaleMode:  "manual",
    scaleValue: parseScaleValue(sp.scaleValue, 100),
    anchorH:    sp.anchorH || "center",
    anchorV:    sp.anchorV || "center",
    offsetX:    sp.offsetX || 0,
    offsetY:    sp.offsetY || 0,
    visibleLayers: parseLayerString(sp.visibleLayers)
  };
}

function showExportOverlay(profile) {
  if (elExportModalTitle) elExportModalTitle.textContent = profile.label;
  elExportCheckList.innerHTML = "";

  profile.subProfiles.forEach(sp => {
    const row = document.createElement("label");
    row.className = "export-check-row";

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = false;
    cb.dataset.subId = sp.id;

    const labelDiv = document.createElement("div");
    labelDiv.className = "export-check-label";

    const nameEl = document.createElement("div");
    nameEl.className = "export-check-name";
    nameEl.textContent = sp.label;

    const infoEl = document.createElement("div");
    infoEl.className = "export-check-info";
    const bgText2 = sp.bgMode === "transparent" ? "transparente" : "#" + (sp.bgColor || "FFFFFF");
    const resText2 = (sp.resolutions || []).map(r => `${r.width}x${r.height}`).join(", ");
    infoEl.textContent = `${resText2}px | ${bgText2}`;

    labelDiv.appendChild(nameEl);
    labelDiv.appendChild(infoEl);

    row.appendChild(cb);
    row.appendChild(labelDiv);
    elExportCheckList.appendChild(row);
  });

  elExportOverlay.style.display = "flex";
  document.body.classList.add("export-open");
}

function hideExportOverlay() {
  elExportOverlay.style.display = "none";
  if (!elBatchExportOverlay || elBatchExportOverlay.style.display !== "flex") {
    document.body.classList.remove("export-open");
  }
}

async function onProcessImage() {
  const profile = profiles.find(p => p.id === activeProfileId);
  if (!profile) {
    showStatus("Selecione um perfil na lista.", "error");
    return;
  }
  if (!profile.subProfiles || profile.subProfiles.length === 0) {
    showStatus("Perfil não tem variantes configuradas.", "error");
    return;
  }
  if (!app.activeDocument) {
    showStatus("Nenhum documento aberto no Photoshop.", "error");
    return;
  }

  // Sempre mostrar overlay para escolher variantes
  showExportOverlay(profile);
}

function getCheckedBatchVariantKeys() {
  if (!elBatchExportProfileList) return new Set();
  const checked = elBatchExportProfileList.querySelectorAll("input[type='checkbox'][data-variant-key]:checked");
  const selectedKeys = new Set();
  checked.forEach(cb => selectedKeys.add(cb.dataset.variantKey));
  return selectedKeys;
}

function getBatchTagFilterValue() {
  if (!elBatchExportTagFilter) return "";
  return normalizeProductTagValue(elBatchExportTagFilter.value);
}

function normalizeVariantNameInputValue(value) {
  return (value || "")
    .toString()
    .replace(/[\r\n\t]/g, " ")
    .replace(/ {2,}/g, " ")
    .toLocaleUpperCase("pt-BR");
}

function normalizeVariantNameValue(value) {
  return normalizeVariantNameInputValue(value).trim();
}

function normalizeVariantNameToken(value) {
  return normalizeVariantNameValue(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("pt-BR");
}

function getBatchVariantNameFilterValue() {
  if (!elBatchExportVariantFilter) return "";
  return normalizeVariantNameValue(elBatchExportVariantFilter.value);
}

function hasSelectedBatchVariantNameFilter() {
  const variantFilterValue = getBatchVariantNameFilterValue();
  if (!variantFilterValue) return false;
  return !!normalizeVariantNameToken(variantFilterValue);
}

function setBatchVariantListVisible(visible) {
  if (!elBatchExportListWrap) return;
  elBatchExportListWrap.style.display = visible ? "flex" : "none";
}

function setBatchFilterDropdownOpen(rowEl, isOpen) {
  if (!rowEl) return;
  rowEl.classList.toggle("dropdown-open", !!isOpen);
}

function getBatchTagPoolForSelectedGroup() {
  const selectedGroup = getSelectedBatchGroupOption();
  if (!selectedGroup) return [];

  const tags = [];
  const seen = new Set();

  selectedGroup.profiles.forEach((profile) => {
    (profile.subProfiles || []).forEach((sp) => {
      parseProductTagString(sp.productTags || "").forEach((rawTag) => {
        const normalizedTag = normalizeProductTagValue(rawTag);
        if (!normalizedTag) return;
        const key = normalizedTag.toLocaleLowerCase("pt-BR");
        if (seen.has(key)) return;
        seen.add(key);
        tags.push(normalizedTag);
      });
    });
  });

  return tags.sort((a, b) => a.localeCompare(b, "pt-BR", { sensitivity: "base" }));
}

function getBatchVariantNamePoolForSelectedGroup() {
  const selectedGroup = getSelectedBatchGroupOption();
  if (!selectedGroup) return [];

  const tagFilter = getBatchTagFilterValue();
  function collectVariantNames(requireRepeatedAcrossProfiles) {
    const variantsByToken = new Map();

    selectedGroup.profiles.forEach((profile) => {
      const profileTokens = new Set();
      (profile.subProfiles || [])
        .filter((sp) => subProfileMatchesBatchTagFilter(sp, tagFilter))
        .forEach((sp) => {
          const label = normalizeVariantNameValue(sp.label || "Sem nome");
          const token = normalizeVariantNameToken(label);
          if (!token || profileTokens.has(token)) return;

          profileTokens.add(token);
          if (!variantsByToken.has(token)) {
            variantsByToken.set(token, { label, profileIds: new Set() });
          }
          variantsByToken.get(token).profileIds.add(profile.id);
        });
    });

    return Array.from(variantsByToken.values())
      .filter((item) => !requireRepeatedAcrossProfiles || item.profileIds.size >= 2)
      .map((item) => item.label)
      .sort((a, b) => a.localeCompare(b, "pt-BR", { sensitivity: "base" }));
  }

  const repeatedNames = collectVariantNames(true);
  if (!tagFilter || repeatedNames.length > 0) return repeatedNames;

  // Com tag ativa, se nao houver nomes repetidos em 2+ perfis,
  // exibe os nomes disponiveis para nao bloquear o subfiltro.
  return collectVariantNames(false);
}

function hideBatchTagFilterSuggestions() {
  batchTagFilterSuggestionItems = [];
  batchTagFilterSuggestionIndex = -1;
  setBatchFilterDropdownOpen(elBatchExportTagFilterRow, false);
  if (!elBatchExportTagSuggestions) return;
  elBatchExportTagSuggestions.style.display = "none";
  elBatchExportTagSuggestions.innerHTML = "";
}

function hideBatchVariantNameSuggestions() {
  batchVariantNameSuggestionItems = [];
  batchVariantNameSuggestionIndex = -1;
  setBatchFilterDropdownOpen(elBatchExportVariantFilterRow, false);
  if (!elBatchExportVariantSuggestions) return;
  elBatchExportVariantSuggestions.style.display = "none";
  elBatchExportVariantSuggestions.innerHTML = "";
}

function resolveBatchVariantNameSuggestionFromEvent(e) {
  if (!elBatchExportVariantSuggestions) return "";

  const rawTarget = e ? e.target : null;
  const targetEl = rawTarget && rawTarget.nodeType === 1
    ? rawTarget
    : (rawTarget && rawTarget.parentElement ? rawTarget.parentElement : null);
  const directButton = targetEl && typeof targetEl.closest === "function"
    ? targetEl.closest(".product-tag-suggestion")
    : null;
  if (directButton && directButton.dataset && directButton.dataset.variantLabel) {
    return directButton.dataset.variantLabel;
  }

  if (!e || typeof e.clientY !== "number") return "";
  const containerRect = elBatchExportVariantSuggestions.getBoundingClientRect();
  if (!containerRect || containerRect.height <= 0) return "";
  if (e.clientY < containerRect.top || e.clientY > containerRect.bottom) return "";

  const buttons = Array.from(
    elBatchExportVariantSuggestions.querySelectorAll(".product-tag-suggestion")
  );
  if (buttons.length === 0) return "";

  let closestButton = null;
  let closestDistance = Number.POSITIVE_INFINITY;
  buttons.forEach((btn) => {
    const rect = btn.getBoundingClientRect();
    const centerY = rect.top + (rect.height / 2);
    const distance = Math.abs(e.clientY - centerY);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestButton = btn;
    }
  });

  return closestButton && closestButton.dataset
    ? (closestButton.dataset.variantLabel || "")
    : "";
}

function onBatchVariantNameSuggestionPointerEvent(e) {
  if (!elBatchExportVariantSuggestions || elBatchExportVariantSuggestions.style.display === "none") return;
  if (typeof e.button === "number" && e.button !== 0) return;
  const variantLabel = resolveBatchVariantNameSuggestionFromEvent(e);
  if (!variantLabel) return;
  e.preventDefault();
  e.stopPropagation();
  applyBatchVariantNameSuggestion(variantLabel);
}

function applyBatchVariantNameSuggestion(variantLabel) {
  if (!elBatchExportVariantFilter) return;
  const normalizedValue = normalizeVariantNameValue(variantLabel);
  if (!normalizedValue) return;
  elBatchExportVariantFilter.value = normalizedValue;
  hideBatchVariantNameSuggestions();
  renderBatchVariantList();
}

function renderBatchVariantNameSuggestions() {
  if (!elBatchExportVariantSuggestions) return;
  elBatchExportVariantSuggestions.innerHTML = "";

  if (batchVariantNameSuggestionItems.length === 0) {
    setBatchFilterDropdownOpen(elBatchExportVariantFilterRow, false);
    elBatchExportVariantSuggestions.style.display = "none";
    return;
  }

  batchVariantNameSuggestionItems.forEach((label, idx) => {
    const item = document.createElement("div");
    item.className = idx === batchVariantNameSuggestionIndex
      ? "product-tag-suggestion active"
      : "product-tag-suggestion";
    item.setAttribute("role", "button");
    item.dataset.variantLabel = label;
    item.textContent = label;
    elBatchExportVariantSuggestions.appendChild(item);
  });

  setBatchFilterDropdownOpen(elBatchExportVariantFilterRow, true);
  elBatchExportVariantSuggestions.style.display = "block";
}

function buildBatchVariantNameSuggestionItems(rawInput) {
  const queryValue = normalizeVariantNameValue(rawInput);
  const pool = getBatchVariantNamePoolForSelectedGroup();
  if (!queryValue) return pool;
  const queryToken = normalizeVariantNameToken(queryValue);
  return pool
    .filter((label) => normalizeVariantNameToken(label).startsWith(queryToken));
}

function updateBatchVariantNameSuggestions() {
  if (!elBatchExportVariantFilter) return;
  batchVariantNameSuggestionItems = buildBatchVariantNameSuggestionItems(elBatchExportVariantFilter.value);
  batchVariantNameSuggestionIndex = -1;
  renderBatchVariantNameSuggestions();
}

function selectBatchVariantNameSuggestionByIndex(nextIndex) {
  const total = batchVariantNameSuggestionItems.length;
  if (total === 0) return;
  const normalized = ((nextIndex % total) + total) % total;
  batchVariantNameSuggestionIndex = normalized;
  renderBatchVariantNameSuggestions();
}

function swallowWheelEvent(e) {
  if (!e) return;
  e.preventDefault();
  e.stopPropagation();
}

function onWheelScrollInsideContainer(e) {
  if (!e || !e.currentTarget) return;
  const container = e.currentTarget;
  const deltaY = typeof e.deltaY === "number" ? e.deltaY : 0;
  const deltaX = typeof e.deltaX === "number" ? e.deltaX : 0;
  if (deltaY !== 0) container.scrollTop += deltaY;
  if (deltaX !== 0) container.scrollLeft += deltaX;
  e.preventDefault();
  e.stopPropagation();
}

function stopHostShortcutPropagation(e) {
  if (!e) return;
  if (e.key === "Tab") return;
  if (typeof e.stopImmediatePropagation === "function") {
    e.stopImmediatePropagation();
  }
  e.stopPropagation();
}

function isExportOverlayOpen() {
  return !!(elExportOverlay && elExportOverlay.style.display === "flex");
}

function isBatchExportOverlayOpen() {
  return !!(elBatchExportOverlay && elBatchExportOverlay.style.display === "flex");
}

function isAnyExportOverlayOpen() {
  return isExportOverlayOpen() || isBatchExportOverlayOpen();
}

function isElementInsideOpenExportOverlay(element) {
  if (!element || element.nodeType !== 1) return false;
  if (isBatchExportOverlayOpen() && elBatchExportOverlay && elBatchExportOverlay.contains(element)) {
    return true;
  }
  if (isExportOverlayOpen() && elExportOverlay && elExportOverlay.contains(element)) {
    return true;
  }
  return false;
}

function isTextEntryElement(target) {
  if (!target || target.nodeType !== 1) return false;
  if (target.isContentEditable) return true;
  const tag = (target.tagName || "").toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag !== "INPUT") return false;
  const type = (target.type || "text").toLowerCase();
  return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"].includes(type);
}

function trapHostShortcutsWhileExportOverlayOpen(e) {
  if (!isAnyExportOverlayOpen()) return;
  if (!e) return;

  const activeEl = document.activeElement && document.activeElement.nodeType === 1
    ? document.activeElement
    : null;
  const targetEl = e.target && e.target.nodeType === 1 ? e.target : null;
  const insideOverlay = isElementInsideOpenExportOverlay(targetEl)
    || isElementInsideOpenExportOverlay(activeEl);
  const isTextEntry = isTextEntryElement(targetEl) || isTextEntryElement(activeEl);

  if (!insideOverlay) {
    e.preventDefault();
    if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
    e.stopPropagation();
    if (isBatchExportOverlayOpen() && lastExportTextInput && typeof lastExportTextInput.focus === "function") {
      try { lastExportTextInput.focus(); } catch (_) {}
    }
    return;
  }

  // Em campo de texto, mantem o fluxo normal do input.
  // O bloqueio de atalhos nessa situacao ja acontece nos listeners do proprio input.
  if (isTextEntry) {
    return;
  }

  if (e.key === "Tab") {
    if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
    e.stopPropagation();
    return;
  }

  if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
  e.stopPropagation();
  const allowsModalControls = e.key === "Enter"
    || e.key === "Escape"
    || e.key === " "
    || e.key === "Spacebar"
    || e.key === "ArrowDown"
    || e.key === "ArrowUp"
    || e.key === "ArrowLeft"
    || e.key === "ArrowRight";
  if (e.type === "keydown" && !allowsModalControls) {
    e.preventDefault();
  }
}

function resolveBatchTagFilterSuggestionFromEvent(e) {
  if (!elBatchExportTagSuggestions) return "";

  const rawTarget = e ? e.target : null;
  const targetEl = rawTarget && rawTarget.nodeType === 1
    ? rawTarget
    : (rawTarget && rawTarget.parentElement ? rawTarget.parentElement : null);
  const directButton = targetEl && typeof targetEl.closest === "function"
    ? targetEl.closest(".product-tag-suggestion")
    : null;
  if (directButton && directButton.dataset && directButton.dataset.tag) {
    return directButton.dataset.tag;
  }

  // Fallback: quando o host reporta o clique no container/borda,
  // escolhe a sugestao visualmente mais proxima no eixo Y.
  if (!e || typeof e.clientY !== "number") return "";
  const containerRect = elBatchExportTagSuggestions.getBoundingClientRect();
  if (!containerRect || containerRect.height <= 0) return "";
  if (e.clientY < containerRect.top || e.clientY > containerRect.bottom) return "";

  const buttons = Array.from(
    elBatchExportTagSuggestions.querySelectorAll(".product-tag-suggestion")
  );
  if (buttons.length === 0) return "";

  let closestButton = null;
  let closestDistance = Number.POSITIVE_INFINITY;
  buttons.forEach((btn) => {
    const rect = btn.getBoundingClientRect();
    const centerY = rect.top + (rect.height / 2);
    const distance = Math.abs(e.clientY - centerY);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestButton = btn;
    }
  });

  return closestButton && closestButton.dataset
    ? (closestButton.dataset.tag || "")
    : "";
}

function onBatchTagFilterSuggestionPointerEvent(e) {
  if (!elBatchExportTagSuggestions || elBatchExportTagSuggestions.style.display === "none") return;
  if (typeof e.button === "number" && e.button !== 0) return;
  const tagValue = resolveBatchTagFilterSuggestionFromEvent(e);
  if (!tagValue) return;
  e.preventDefault();
  e.stopPropagation();
  applyBatchTagFilterSuggestion(tagValue);
}

function focusBatchVariantFilterAndShowSuggestions() {
  if (!elBatchExportVariantFilter) {
    updateBatchVariantNameSuggestions();
    return;
  }

  const focusAndRender = () => {
    if (!isBatchExportOverlayOpen()) return;
    lastExportTextInput = elBatchExportVariantFilter;
    try {
      elBatchExportVariantFilter.focus();
    } catch (_) {}
    updateBatchVariantNameSuggestions();
  };

  // Executa agora e no proximo frame para cobrir timings diferentes do host UXP.
  focusAndRender();
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(focusAndRender);
  } else {
    setTimeout(focusAndRender, 0);
  }
}

function applyBatchTagFilterSuggestion(tagValue) {
  if (!elBatchExportTagFilter) return;
  const normalizedTag = normalizeProductTagValue(tagValue);
  if (!normalizedTag) return;
  elBatchExportTagFilter.value = normalizedTag;
  setBatchTagFilterError("");
  hideBatchTagFilterSuggestions();
  if (elBatchExportVariantFilter) {
    elBatchExportVariantFilter.value = "";
  }
  renderBatchVariantList();
  focusBatchVariantFilterAndShowSuggestions();
}

function renderBatchTagFilterSuggestions() {
  if (!elBatchExportTagSuggestions) return;
  elBatchExportTagSuggestions.innerHTML = "";

  if (batchTagFilterSuggestionItems.length === 0) {
    setBatchFilterDropdownOpen(elBatchExportTagFilterRow, false);
    elBatchExportTagSuggestions.style.display = "none";
    return;
  }

  batchTagFilterSuggestionItems.forEach((tag, idx) => {
    const item = document.createElement("div");
    item.className = idx === batchTagFilterSuggestionIndex
      ? "product-tag-suggestion active"
      : "product-tag-suggestion";
    item.setAttribute("role", "button");
    item.dataset.tag = tag;
    item.textContent = tag;
    elBatchExportTagSuggestions.appendChild(item);
  });

  setBatchFilterDropdownOpen(elBatchExportTagFilterRow, true);
  elBatchExportTagSuggestions.style.display = "block";
  collapseBatchTagFilterSelectionIfActive();
}

function keepBatchTagFilterFocusedAfterSuggestionRender() {
  if (!elBatchExportTagFilter) return;

  // Se o foco saiu para a lista, traz de volta sem selecionar o texto.
  const restore = () => {
    if (!isBatchExportOverlayOpen()) return;
    const activeEl = document.activeElement;
    if (activeEl === elBatchExportTagFilter) return;
    try {
      elBatchExportTagFilter.focus();
      if (typeof elBatchExportTagFilter.setSelectionRange === "function") {
        const pos = (elBatchExportTagFilter.value || "").length;
        elBatchExportTagFilter.setSelectionRange(pos, pos);
      }
    } catch (_) {}
  };

  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(restore);
  } else {
    setTimeout(restore, 0);
  }
}

function collapseBatchTagFilterSelectionIfActive() {
  if (!elBatchExportTagFilter) return;
  if (document.activeElement !== elBatchExportTagFilter) return;
  const start = elBatchExportTagFilter.selectionStart;
  const end = elBatchExportTagFilter.selectionEnd;
  if (typeof start === "number" && typeof end === "number" && start !== end) {
    try {
      const pos = elBatchExportTagFilter.value.length;
      if (typeof elBatchExportTagFilter.setSelectionRange === "function") {
        elBatchExportTagFilter.setSelectionRange(pos, pos);
      }
    } catch (_) {}
  }
}

function buildBatchTagFilterSuggestionItems(rawInput) {
  const query = normalizeProductTagValue(rawInput);
  const pool = getBatchTagPoolForSelectedGroup();
  if (!query) return [];
  const queryKey = query.toLocaleLowerCase("pt-BR");
  return pool
    .filter(tag => tag.toLocaleLowerCase("pt-BR").includes(queryKey))
    .slice(0, 10);
}

function updateBatchTagFilterSuggestions() {
  if (!elBatchExportTagFilter) return;
  batchTagFilterSuggestionItems = buildBatchTagFilterSuggestionItems(elBatchExportTagFilter.value);
  batchTagFilterSuggestionIndex = -1;
  renderBatchTagFilterSuggestions();
}

function selectBatchTagFilterSuggestionByIndex(nextIndex) {
  const total = batchTagFilterSuggestionItems.length;
  if (total === 0) return;
  const normalized = ((nextIndex % total) + total) % total;
  batchTagFilterSuggestionIndex = normalized;
  renderBatchTagFilterSuggestions();
}

function subProfileMatchesBatchTagFilter(sp, normalizedFilter) {
  if (!normalizedFilter) return true;
  const filterKey = normalizedFilter.toLocaleLowerCase("pt-BR");
  const tagList = parseProductTagString(sp.productTags || "")
    .map(tag => normalizeProductTagValue(tag))
    .filter(Boolean);
  if (tagList.length === 0) return false;
  return tagList.some(tag => tag.toLocaleLowerCase("pt-BR").startsWith(filterKey));
}

function subProfileMatchesBatchVariantNameFilter(sp, normalizedVariantFilter) {
  if (!normalizedVariantFilter) return true;
  const currentToken = normalizeVariantNameToken(sp && sp.label ? sp.label : "");
  const filterToken = normalizeVariantNameToken(normalizedVariantFilter);
  if (!filterToken) return true;
  return currentToken === filterToken;
}

function updateBatchSummary() {
  if (!elBatchExportSummary) return;
  const selectedGroup = getSelectedBatchGroupOption();
  if (!selectedGroup) {
    elBatchExportSummary.textContent = "Nenhum grupo disponivel para exportacao.";
    return;
  }

  const totalNames = batchVariantGroups.length;
  if (totalNames === 0) {
    const currentTagFilter = getBatchTagFilterValue();
    const currentVariantFilter = getBatchVariantNameFilterValue();
    if (currentTagFilter && currentVariantFilter) {
      elBatchExportSummary.textContent = `Grupo "${selectedGroup.label}" sem variantes com a tag "${currentTagFilter}" e nome "${currentVariantFilter}".`;
    } else if (currentTagFilter) {
      elBatchExportSummary.textContent = `Grupo "${selectedGroup.label}" sem variantes com a tag "${currentTagFilter}".`;
    } else if (currentVariantFilter) {
      elBatchExportSummary.textContent = `Grupo "${selectedGroup.label}" sem variantes com o nome "${currentVariantFilter}".`;
    } else {
      elBatchExportSummary.textContent = `Grupo "${selectedGroup.label}" sem variantes para exportacao.`;
    }
    return;
  }

  const selectedKeys = getCheckedBatchVariantKeys();
  if (selectedKeys.size === 0) {
    elBatchExportSummary.textContent = `Grupo "${selectedGroup.label}": nenhuma variante selecionada (${totalNames} variante(s) disponivel(is)).`;
    return;
  }

  let selectedVariants = 0;
  const selectedProfiles = new Set();
  batchVariantGroups.forEach(item => {
    if (!selectedKeys.has(item.key)) return;
    selectedVariants += 1;
    selectedProfiles.add(item.profileId);
  });

  elBatchExportSummary.textContent = `Grupo "${selectedGroup.label}": ${selectedVariants} variante(s) selecionada(s) em ${selectedProfiles.size} perfil(is).`;
}

function setBatchTagFilterError(message) {
  if (!elBatchExportTagFilter || !elBatchExportNameError) return;
  if (message) {
    elBatchExportTagFilter.classList.add("invalid");
    elBatchExportNameError.textContent = message;
    elBatchExportNameError.classList.add("show");
    return;
  }
  elBatchExportTagFilter.classList.remove("invalid");
  elBatchExportNameError.textContent = "";
  elBatchExportNameError.classList.remove("show");
}

function buildBatchGroupOptions() {
  ensureGroupStateSync();
  const options = [];
  const profilesWithVariants = profiles.filter(p => p.subProfiles && p.subProfiles.length > 0);

  if (profilesWithVariants.length === 0) {
    batchGroupOptions = [];
    return;
  }

  profileGroups.forEach(group => {
    const groupProfiles = profilesWithVariants.filter(profile => profile.groupId === group.id);
    if (groupProfiles.length === 0) return;
    options.push({
      id: String(group.id),
      label: group.label,
      profiles: groupProfiles
    });
  });

  batchGroupOptions = options;
}

function getSelectedBatchGroupOption() {
  if (!activeGroupId) return null;
  return batchGroupOptions.find(option => option.id === String(activeGroupId)) || null;
}

function buildBatchVariantGroupsForSelectedGroup() {
  const selectedGroup = getSelectedBatchGroupOption();
  const list = [];
  const tagFilter = getBatchTagFilterValue();
  const variantNameFilter = getBatchVariantNameFilterValue();

  if (!selectedGroup) {
    batchVariantGroups = [];
    return;
  }

  selectedGroup.profiles.forEach(profile => {
    const sortedSubs = (profile.subProfiles || [])
      .filter(sp => subProfileMatchesBatchTagFilter(sp, tagFilter))
      .filter(sp => subProfileMatchesBatchVariantNameFilter(sp, variantNameFilter))
      .sort((a, b) =>
        (a.label || "").localeCompare((b.label || ""), "pt-BR", { sensitivity: "base" })
      );

    sortedSubs.forEach(sp => {
      list.push({
        key: `${profile.id}::${sp.id}`,
        label: (sp.label || "").trim() || "Sem nome",
        profileId: profile.id,
        profileLabel: profile.label,
        subId: sp.id
      });
    });
  });

  batchVariantGroups = list;
}

function buildBatchSelectAllRow() {
  const row = document.createElement("label");
  row.className = "export-check-row batch-variant-row batch-select-all-row";

  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = false;
  cb.dataset.role = "batch-select-all";

  const labelDiv = document.createElement("div");
  labelDiv.className = "export-check-label";

  const nameEl = document.createElement("div");
  nameEl.className = "export-check-name";
  nameEl.textContent = "Selecionar tudo";

  labelDiv.appendChild(nameEl);
  row.appendChild(cb);
  row.appendChild(labelDiv);

  cb.addEventListener("change", () => {
    cb.indeterminate = false;
    setBatchSelection(cb.checked);
  });

  return row;
}

function buildBatchVariantRow(item) {
  const row = document.createElement("label");
  row.className = "export-check-row batch-variant-row";

  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = false;
  cb.dataset.variantKey = item.key;

  const labelDiv = document.createElement("div");
  labelDiv.className = "export-check-label";

  const nameEl = document.createElement("div");
  nameEl.className = "export-check-name";
  // Visual do modal: mostrar perfil na lista; exportacao continua baseada na variante real.
  nameEl.textContent = (item.profileLabel || "Perfil").toString().trim() || "Perfil";

  labelDiv.appendChild(nameEl);

  row.appendChild(cb);
  row.appendChild(labelDiv);

  cb.addEventListener("change", () => {
    syncBatchSelectAllCheckboxState();
    updateBatchSummary();
  });
  return row;
}

function syncBatchSelectAllCheckboxState() {
  if (!elBatchExportProfileList) return;

  const masterCheckbox = elBatchExportProfileList.querySelector("input[type='checkbox'][data-role='batch-select-all']");
  if (!masterCheckbox) return;

  const variantCheckboxes = Array.from(
    elBatchExportProfileList.querySelectorAll("input[type='checkbox'][data-variant-key]")
  );
  if (variantCheckboxes.length === 0) {
    masterCheckbox.checked = false;
    masterCheckbox.indeterminate = false;
    masterCheckbox.disabled = true;
    return;
  }

  const checkedCount = variantCheckboxes.filter(cb => cb.checked).length;
  masterCheckbox.disabled = false;
  masterCheckbox.checked = checkedCount === variantCheckboxes.length;
  masterCheckbox.indeterminate = checkedCount > 0 && checkedCount < variantCheckboxes.length;
}

function renderBatchVariantList() {
  if (!elBatchExportProfileList) return;
  const shouldShowVariantList = hasSelectedBatchVariantNameFilter();
  if (!shouldShowVariantList) {
    setBatchVariantListVisible(false);
    batchVariantGroups = [];
    elBatchExportProfileList.innerHTML = "";
    updateBatchSummary();
    return;
  }

  setBatchVariantListVisible(true);
  elBatchExportProfileList.innerHTML = "";
  buildBatchVariantGroupsForSelectedGroup();

  if (batchVariantGroups.length === 0) {
    const empty = document.createElement("div");
    empty.className = "batch-profile-empty";
    const currentTagFilter = getBatchTagFilterValue();
    const currentVariantFilter = getBatchVariantNameFilterValue();
    if (currentTagFilter && currentVariantFilter) {
      empty.textContent = `Nenhuma variante encontrada com a tag "${currentTagFilter}" e nome "${currentVariantFilter}".`;
    } else if (currentTagFilter) {
      empty.textContent = `Nenhuma variante encontrada com a tag "${currentTagFilter}".`;
    } else if (currentVariantFilter) {
      empty.textContent = `Nenhuma variante encontrada com o nome "${currentVariantFilter}".`;
    } else {
      empty.textContent = "Nenhuma variante encontrada para este grupo.";
    }
    elBatchExportProfileList.appendChild(empty);
    updateBatchSummary();
    return;
  }

  elBatchExportProfileList.appendChild(buildBatchSelectAllRow());

  batchVariantGroups.forEach(item => {
    const row = buildBatchVariantRow(item);
    elBatchExportProfileList.appendChild(row);
  });

  // Garantir que nenhum checkbox venha marcado por padrao.
  setBatchSelection(false);
  syncBatchSelectAllCheckboxState();
  updateBatchSummary();
}

function showBatchExportOverlay() {
  if (!elBatchExportOverlay || !elBatchExportProfileList) return;
  elBatchExportProfileList.innerHTML = "";
  setBatchVariantListVisible(false);
  lastExportTextInput = null;
  setBatchTagFilterError("");
  if (elBatchExportTagFilter) elBatchExportTagFilter.value = "";
  if (elBatchExportVariantFilter) elBatchExportVariantFilter.value = "";
  hideBatchTagFilterSuggestions();
  hideBatchVariantNameSuggestions();
  buildBatchGroupOptions();
  const selectedGroup = getSelectedBatchGroupOption();
  if (!selectedGroup) {
    showStatus("Selecione um grupo na tela inicial para exportar em lote.", "error");
    return;
  }
  renderBatchVariantList();
  elBatchExportOverlay.style.display = "flex";
  document.body.classList.add("export-open");
}

function hideBatchExportOverlay() {
  if (elBatchExportOverlay) elBatchExportOverlay.style.display = "none";
  hideBatchTagFilterSuggestions();
  hideBatchVariantNameSuggestions();
  if (!elExportOverlay || elExportOverlay.style.display !== "flex") {
    document.body.classList.remove("export-open");
  }
}

function setBatchSelection(checked) {
  if (!elBatchExportProfileList) return;
  const checkboxes = elBatchExportProfileList.querySelectorAll("input[type='checkbox'][data-variant-key]");
  checkboxes.forEach(cb => { cb.checked = checked; });
  syncBatchSelectAllCheckboxState();
  updateBatchSummary();
}

function collectBatchSelections() {
  const selectedGroup = getSelectedBatchGroupOption();
  if (!selectedGroup) return [];
  const selectedKeys = getCheckedBatchVariantKeys();
  if (selectedKeys.size === 0) return [];

  const byProfile = new Map();
  batchVariantGroups.forEach(item => {
    if (!selectedKeys.has(item.key)) return;
    if (!byProfile.has(item.profileId)) byProfile.set(item.profileId, new Set());
    byProfile.get(item.profileId).add(item.subId);
  });

  const selections = [];
  selectedGroup.profiles.forEach(profile => {
    const subSet = byProfile.get(profile.id);
    if (!subSet) return;
    const selectedSubs = (profile.subProfiles || []).filter(sp => subSet.has(sp.id));
    if (selectedSubs.length > 0) {
      selections.push({ profile, subList: selectedSubs });
    }
  });

  return selections;
}

function onProcessBatch() {
  const profilesWithVariants = profiles.filter(p => p.subProfiles && p.subProfiles.length > 0);
  if (profilesWithVariants.length === 0) {
    showStatus("Nenhum perfil com variantes para exportar.", "error");
    return;
  }
  if (!app.activeDocument) {
    showStatus("Nenhum documento aberto no Photoshop.", "error");
    return;
  }

  if (!activeGroupId || !getGroupById(activeGroupId)) {
    showStatus("Selecione um grupo na tela inicial para exportar em lote.", "error");
    return;
  }

  const activeGroupProfilesWithVariants = profiles.filter(profile =>
    profile.groupId === activeGroupId
    && profile.subProfiles
    && profile.subProfiles.length > 0
  );
  if (activeGroupProfilesWithVariants.length === 0) {
    showStatus("O grupo selecionado nao possui perfis com variantes para exportar.", "error");
    return;
  }

  showBatchExportOverlay();
}

async function pickSaveFolder() {
  try {
    const folder = await localFS.getFolder();
    return folder;
  } catch (e) {
    // Usuario cancelou
    return null;
  }
}

function sanitizeFolderName(name) {
  const safe = (name || "").replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
  return safe || "Sem nome";
}

function normalizeExportNamePart(value) {
  return (value || "")
    .toString()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function buildBatchExportFileName(baseName, variantLabel, resolution) {
  const base = normalizeExportNamePart(baseName) || "arquivo";
  const variant = normalizeExportNamePart(variantLabel) || "variante";
  const res = `${resolution.width}x${resolution.height}px`;
  return `${base}_${variant}_${res}`;
}

async function getOrCreateFolder(parentFolder, folderName) {
  const safeName = sanitizeFolderName(folderName);
  const targetKey = safeName.toLocaleLowerCase("pt-BR");

  try {
    const entries = await parentFolder.getEntries();
    const existing = entries.find((entry) =>
      entry.isFolder && entry.name.toLocaleLowerCase("pt-BR") === targetKey
    );
    if (existing) return existing;
  } catch (e) {
    // Continua para tentativa de criacao
  }

  try {
    return await parentFolder.createFolder(safeName);
  } catch (e) {
    const entries = await parentFolder.getEntries();
    const existing = entries.find((entry) =>
      entry.isFolder && entry.name.toLocaleLowerCase("pt-BR") === targetKey
    );
    if (existing) return existing;
    throw e;
  }
}

async function saveDocumentAs(doc, folder, fileName, isTransparent, dpi) {
  // Definir DPI do documento antes de salvar
  if (dpi && dpi > 0) {
    await batchPlay([{
      _obj: "imageSize",
      resolution: { _unit: "densityUnit", _value: dpi },
      constrainProportions: true,
      scaleStyles: false,
      interfaceIconFrameDimmed: { _enum: "interpolationType", _value: "bicubicAutomatic" }
    }], {});
  }

  const ext = isTransparent ? "png" : "jpg";
  const fullName = fileName.replace(/[\\/:*?"<>|]/g, "_") + "." + ext;
  const file = await folder.createFile(fullName, { overwrite: true });
  const token = await localFS.createSessionToken(file);

  if (isTransparent) {
    await batchPlay([{
      _obj: "save",
      as: {
        _obj: "PNGFormat",
        method: { _enum: "PNGMethod", _value: "moderate" },
        PNGInterlaceType: { _enum: "PNGInterlaceType", _value: "PNGInterlaceNone" }
      },
      in: { _path: token, _kind: "local" },
      copy: true,
      lowerCase: true
    }], {});
  } else {
    await batchPlay([{
      _obj: "save",
      as: {
        _obj: "JPEG",
        extendedQuality: 10,
        matteColor: { _enum: "matteColor", _value: "white" }
      },
      in: { _path: token, _kind: "local" },
      copy: true,
      lowerCase: true
    }], {});
  }
}

function setProcessButtonsDisabled(disabled) {
  if (elBtnProcess) elBtnProcess.disabled = disabled;
  if (elBtnProcessBatch) elBtnProcessBatch.disabled = disabled;
}

async function exportSubListToFolder(profile, subList, rootFolder, namingOptions = null, progressOptions = null) {
  let totalExports = 0;
  const profileFolder = await getOrCreateFolder(rootFolder, profile.label);
  const onProgressStep = async (units = 1) => {
    if (!progressOptions || typeof progressOptions.onStep !== "function") return;
    await progressOptions.onStep(units);
  };

  for (let i = 0; i < subList.length; i++) {
    const sp = subList[i];
    const resolutions = sp.resolutions || [{ width: sp.width || 1000, height: sp.height || 1000 }];
    const exportUnitsForSub = Math.max(1, resolutions.length);
    const hasMultipleResolutions = resolutions.length > 1;
    const resolutionFolderCache = new Map();

    const getResolutionFolder = async (res) => {
      if (!hasMultipleResolutions) return profileFolder;
      const folderName = `${res.width}x${res.height}px`;
      if (resolutionFolderCache.has(folderName)) return resolutionFolderCache.get(folderName);
      const folder = await getOrCreateFolder(profileFolder, folderName);
      resolutionFolderCache.set(folderName, folder);
      return folder;
    };

    const sorted = resolutions
      .map((r, idx) => ({ ...r, idx }))
      .sort((a, b) => (b.width * b.height) - (a.width * a.height));
    const largest = sorted[0];
    const smallerOnes = sorted.slice(1);

    const spData = buildSubProfileData(sp, largest);
    if (spData.width < 1 || spData.height < 1) {
      showStatus(`"${profile.label} / ${sp.label}": dimens\u00F5es inv\u00E1lidas.`, "error");
      await onProgressStep(exportUnitsForSub);
      continue;
    }
    if (spData.visibleLayers.length === 0) {
      showStatus(`"${profile.label} / ${sp.label}": nenhuma camada vis\u00EDvel.`, "error");
      await onProgressStep(exportUnitsForSub);
      continue;
    }
    if (spData.productLayers.length === 0) {
      showStatus(`"${profile.label} / ${sp.label}": nenhuma camada do produto.`, "error");
      await onProgressStep(exportUnitsForSub);
      continue;
    }
    if (spData.bgMode === "solid" && !hexToRgb(spData.bgColor)) {
      showStatus(`"${profile.label} / ${sp.label}": cor hex inv\u00E1lida.`, "error");
      await onProgressStep(exportUnitsForSub);
      continue;
    }

    const isTransparent = spData.bgMode === "transparent";
    const labelText = `${profile.label} - ${sp.label}`;

    console.log(`[Exporter] === PROCESSANDO "${profile.label} / ${sp.label}" ${largest.width}x${largest.height} (principal) ===`);

    await executeAsModal(async () => {
      await batchPlay([{ _obj: "duplicate", _target: [{ _ref: "document", _enum: "ordinal", _value: "first" }] }], {});
    }, { commandName: "Duplicar documento" });

    const mainDoc = app.activeDocument;

    try {
      showStatus(`Processando "${profile.label} / ${sp.label}" ${largest.width}x${largest.height}...`, "working");
      await processSingleSubProfile(spData, labelText, "");

      const fileName = (namingOptions && namingOptions.mode === "batchCustom")
        ? buildBatchExportFileName(namingOptions.baseName, sp.label, largest)
        : `${profile.label} - ${sp.label}${resolutions.length > 1 ? ` - ${largest.width}x${largest.height}` : ""}`;
      const largestFolder = await getResolutionFolder(largest);
      showStatus(`Salvando "${profile.label} / ${sp.label}" ${largest.width}x${largest.height}...`, "working");
      await executeAsModal(async () => {
        await saveDocumentAs(mainDoc, largestFolder, fileName, isTransparent, spData.dpi);
      }, { commandName: "Salvar arquivo" });
      totalExports++;
      await onProgressStep(1);

      for (let s = 0; s < smallerOnes.length; s++) {
        const res = smallerOnes[s];
        console.log(`[Exporter] === REDIMENSIONANDO "${profile.label} / ${sp.label}" para ${res.width}x${res.height} ===`);

        await executeAsModal(async () => {
          await batchPlay([{ _obj: "duplicate", _target: [{ _ref: "document", _enum: "ordinal", _value: "first" }] }], {});
        }, { commandName: "Duplicar para redimensionar" });

        const resizedDoc = app.activeDocument;
        try {
          showStatus(`Redimensionando "${profile.label} / ${sp.label}" para ${res.width}x${res.height}...`, "working");
          await executeAsModal(async () => {
            await batchPlay([{
              _obj: "imageSize",
              width: { _unit: "pixelsUnit", _value: res.width },
              height: { _unit: "pixelsUnit", _value: res.height },
              scaleStyles: true,
              constrainProportions: false,
              interfaceIconFrameDimmed: { _enum: "interpolationType", _value: "bicubicAutomatic" }
            }], {});
          }, { commandName: "Redimensionar imagem" });

          const resFileName = (namingOptions && namingOptions.mode === "batchCustom")
            ? buildBatchExportFileName(namingOptions.baseName, sp.label, res)
            : `${profile.label} - ${sp.label} - ${res.width}x${res.height}`;
          const resFolder = await getResolutionFolder(res);
          showStatus(`Salvando "${profile.label} / ${sp.label}" ${res.width}x${res.height}...`, "working");
          await executeAsModal(async () => {
            await saveDocumentAs(resizedDoc, resFolder, resFileName, isTransparent, spData.dpi);
          }, { commandName: "Salvar arquivo" });
          totalExports++;
          await onProgressStep(1);
        } finally {
          await executeAsModal(async () => {
            await batchPlay([{ _obj: "close", saving: { _enum: "yesNo", _value: "no" } }], {});
          }, { commandName: "Fechar redimensionado" });
        }
      }
    } finally {
      await executeAsModal(async () => {
        await batchPlay([{ _obj: "close", saving: { _enum: "yesNo", _value: "no" } }], {});
      }, { commandName: "Fechar duplicata" });
    }
  }

  return totalExports;
}

async function processSelectedSubs(profile, subList) {
  const totalUnits = countTotalExportUnits([{ profile, subList }]);
  setProcessButtonsDisabled(true);
  showProcessingOverlay("Preparando exportacao...", totalUnits);
  await waitForUiRender();

  try {
    showStatus("Selecione a pasta de destino...", "working");
    const baseFolder = await pickSaveFolder();
    if (!baseFolder) {
      showStatus("Exporta\u00E7\u00E3o cancelada.", "warning");
      return;
    }

    showStatus("Processando...", "working");
    await waitForUiRender();

    const totalExports = await exportSubListToFolder(profile, subList, baseFolder, null, {
      onStep: async (step) => {
        advanceProcessingProgress(step);
        await waitForUiRender();
      }
    });
    completeProcessingProgress();
    if (totalExports === 1) {
      showStatus(`Conclu\u00EDdo! 1 imagem exportada.`, "success");
    } else {
      showStatus(`Conclu\u00EDdo! ${totalExports} imagens exportadas.`, "success");
    }
  } catch (err) {
    console.error("Erro:", err);
    showStatus(`Erro: ${err.message}`, "error");
  } finally {
    hideProcessingOverlay();
    setProcessButtonsDisabled(false);
  }
}

async function processBatchSelections(selections, namingOptions) {
  const totalUnits = countTotalExportUnits(selections);
  setProcessButtonsDisabled(true);
  showProcessingOverlay("Preparando exportacao em lote...", totalUnits);
  await waitForUiRender();

  try {
    showStatus("Selecione a pasta de destino...", "working");
    const baseFolder = await pickSaveFolder();
    if (!baseFolder) {
      showStatus("Exporta\u00E7\u00E3o em lote cancelada.", "warning");
      return;
    }

    showStatus("Processando exporta\u00E7\u00E3o em lote...", "working");
    await waitForUiRender();

    let totalExports = 0;
    for (let i = 0; i < selections.length; i++) {
      const item = selections[i];
      totalExports += await exportSubListToFolder(item.profile, item.subList, baseFolder, namingOptions, {
        onStep: async (step) => {
          advanceProcessingProgress(step);
          await waitForUiRender();
        }
      });
    }

    completeProcessingProgress();
    if (totalExports === 1) {
      showStatus("Conclu\u00EDdo! 1 imagem exportada em lote.", "success");
    } else {
      showStatus(`Conclu\u00EDdo! ${totalExports} imagens exportadas em lote.`, "success");
    }
  } catch (err) {
    console.error("Erro:", err);
    showStatus(`Erro: ${err.message}`, "error");
  } finally {
    hideProcessingOverlay();
    setProcessButtonsDisabled(false);
  }
}

if (elBtnProcess) elBtnProcess.addEventListener("click", onProcessImage);
if (elBtnProcessBatch) elBtnProcessBatch.addEventListener("click", onProcessBatch);

elBtnExportCancel.addEventListener("click", hideExportOverlay);
if (elBtnExportClose) elBtnExportClose.addEventListener("click", hideExportOverlay);
if (elBtnBatchExportCancel) elBtnBatchExportCancel.addEventListener("click", hideBatchExportOverlay);
if (elBtnBatchExportClose) elBtnBatchExportClose.addEventListener("click", hideBatchExportOverlay);
if (elBtnBatchSelectAll) elBtnBatchSelectAll.addEventListener("click", () => setBatchSelection(true));
if (elBtnBatchClearAll) elBtnBatchClearAll.addEventListener("click", () => setBatchSelection(false));
if (elBatchExportTagFilter) {
  elBatchExportTagFilter.addEventListener("input", () => {
    const caret = typeof elBatchExportTagFilter.selectionStart === "number"
      ? elBatchExportTagFilter.selectionStart
      : (elBatchExportTagFilter.value || "").length;

    elBatchExportTagFilter.value = normalizeProductTagInputValue(elBatchExportTagFilter.value);
    const safePos = Math.min(caret, elBatchExportTagFilter.value.length);
    if (typeof elBatchExportTagFilter.setSelectionRange === "function") {
      try { elBatchExportTagFilter.setSelectionRange(safePos, safePos); } catch (_) {}
    }

    setBatchTagFilterError("");
    updateBatchTagFilterSuggestions();
    keepBatchTagFilterFocusedAfterSuggestionRender();
    collapseBatchTagFilterSelectionIfActive();
    hideBatchVariantNameSuggestions();
  });
  elBatchExportTagFilter.addEventListener("focus", () => {
    lastExportTextInput = elBatchExportTagFilter;
    hideBatchVariantNameSuggestions();
    if ((elBatchExportTagFilter.value || "").length > 0) {
      updateBatchTagFilterSuggestions();
    }
  });
  elBatchExportTagFilter.addEventListener("blur", () => {
    setTimeout(() => {
      if (document.activeElement === elBatchExportTagFilter) return;
      if (elBatchExportTagSuggestions && document.activeElement && elBatchExportTagSuggestions.contains(document.activeElement)) {
        return;
      }
      const hasText = (elBatchExportTagFilter.value || "").length > 0;
      const hasSuggestions = Array.isArray(batchTagFilterSuggestionItems) && batchTagFilterSuggestionItems.length > 0;
      if (hasText && hasSuggestions) return;
      const normalizedTag = normalizeProductTagValue(elBatchExportTagFilter.value);
      elBatchExportTagFilter.value = normalizedTag;
      renderBatchVariantList();
      hideBatchTagFilterSuggestions();
      if (normalizedTag && document.activeElement === elBatchExportVariantFilter) {
        updateBatchVariantNameSuggestions();
      } else {
        hideBatchVariantNameSuggestions();
      }
    }, 120);
  });
  elBatchExportTagFilter.addEventListener("keydown", (e) => {
    stopHostShortcutPropagation(e);
    if (e.key === "ArrowDown") {
      if (batchTagFilterSuggestionItems.length === 0) {
        updateBatchTagFilterSuggestions();
      }
      if (batchTagFilterSuggestionItems.length === 0) return;
      e.preventDefault();
      const next = batchTagFilterSuggestionIndex < 0 ? 0 : batchTagFilterSuggestionIndex + 1;
      selectBatchTagFilterSuggestionByIndex(next);
      return;
    }
    if (e.key === "ArrowUp") {
      if (batchTagFilterSuggestionItems.length === 0) {
        updateBatchTagFilterSuggestions();
      }
      if (batchTagFilterSuggestionItems.length === 0) return;
      e.preventDefault();
      const next = batchTagFilterSuggestionIndex < 0
        ? batchTagFilterSuggestionItems.length - 1
        : batchTagFilterSuggestionIndex - 1;
      selectBatchTagFilterSuggestionByIndex(next);
      return;
    }
    if (e.key === "Escape") {
      hideBatchTagFilterSuggestions();
      return;
    }
    if (e.key === "Enter") {
      if (batchTagFilterSuggestionIndex >= 0 && batchTagFilterSuggestionItems[batchTagFilterSuggestionIndex]) {
        e.preventDefault();
        applyBatchTagFilterSuggestion(batchTagFilterSuggestionItems[batchTagFilterSuggestionIndex]);
      }
    }
  });
  elBatchExportTagFilter.addEventListener("keypress", stopHostShortcutPropagation);
  elBatchExportTagFilter.addEventListener("keyup", stopHostShortcutPropagation);
}
if (elBatchExportVariantFilter) {
  elBatchExportVariantFilter.addEventListener("input", () => {
    elBatchExportVariantFilter.value = normalizeVariantNameInputValue(elBatchExportVariantFilter.value);
    hideBatchTagFilterSuggestions();
    updateBatchVariantNameSuggestions();
    renderBatchVariantList();
  });
  elBatchExportVariantFilter.addEventListener("focus", () => {
    lastExportTextInput = elBatchExportVariantFilter;
    hideBatchTagFilterSuggestions();
    updateBatchVariantNameSuggestions();
  });
  elBatchExportVariantFilter.addEventListener("blur", () => {
    setTimeout(() => {
      if (document.activeElement === elBatchExportVariantFilter) return;
      if (elBatchExportVariantSuggestions && document.activeElement && elBatchExportVariantSuggestions.contains(document.activeElement)) {
        return;
      }
      elBatchExportVariantFilter.value = normalizeVariantNameValue(elBatchExportVariantFilter.value);
      renderBatchVariantList();
      hideBatchVariantNameSuggestions();
    }, 120);
  });
  elBatchExportVariantFilter.addEventListener("keydown", (e) => {
    stopHostShortcutPropagation(e);
    if (e.key === "ArrowDown") {
      if (batchVariantNameSuggestionItems.length === 0) {
        updateBatchVariantNameSuggestions();
      }
      if (batchVariantNameSuggestionItems.length === 0) return;
      e.preventDefault();
      const next = batchVariantNameSuggestionIndex < 0 ? 0 : batchVariantNameSuggestionIndex + 1;
      selectBatchVariantNameSuggestionByIndex(next);
      return;
    }
    if (e.key === "ArrowUp") {
      if (batchVariantNameSuggestionItems.length === 0) {
        updateBatchVariantNameSuggestions();
      }
      if (batchVariantNameSuggestionItems.length === 0) return;
      e.preventDefault();
      const next = batchVariantNameSuggestionIndex < 0
        ? batchVariantNameSuggestionItems.length - 1
        : batchVariantNameSuggestionIndex - 1;
      selectBatchVariantNameSuggestionByIndex(next);
      return;
    }
    if (e.key === "Escape") {
      hideBatchVariantNameSuggestions();
      return;
    }
    if (e.key === "Enter") {
      if (batchVariantNameSuggestionIndex >= 0 && batchVariantNameSuggestionItems[batchVariantNameSuggestionIndex]) {
        e.preventDefault();
        applyBatchVariantNameSuggestion(batchVariantNameSuggestionItems[batchVariantNameSuggestionIndex]);
      }
    }
  });
  elBatchExportVariantFilter.addEventListener("keypress", stopHostShortcutPropagation);
  elBatchExportVariantFilter.addEventListener("keyup", stopHostShortcutPropagation);
}
if (elBatchExportTagSuggestions) {
  // Delegacao para capturar cliques em toda a linha da sugestao no UXP.
  elBatchExportTagSuggestions.addEventListener("mousedown", onBatchTagFilterSuggestionPointerEvent);
  elBatchExportTagSuggestions.addEventListener("click", onBatchTagFilterSuggestionPointerEvent);
  elBatchExportTagSuggestions.addEventListener("wheel", onWheelScrollInsideContainer, { passive: false });
}
if (elBatchExportVariantSuggestions) {
  // Delegacao para capturar cliques em toda a linha da sugestao no UXP.
  elBatchExportVariantSuggestions.addEventListener("mousedown", onBatchVariantNameSuggestionPointerEvent);
  elBatchExportVariantSuggestions.addEventListener("click", onBatchVariantNameSuggestionPointerEvent);
  elBatchExportVariantSuggestions.addEventListener("wheel", onWheelScrollInsideContainer, { passive: false });
}
if (elBtnConfirmCancel) elBtnConfirmCancel.addEventListener("click", () => resolveDeleteConfirmation(false));
if (elBtnConfirmDelete) elBtnConfirmDelete.addEventListener("click", () => resolveDeleteConfirmation(true));
if (elConfirmOverlay) {
  elConfirmOverlay.addEventListener("click", (e) => {
    if (e.target === elConfirmOverlay) resolveDeleteConfirmation(false);
  });
}
if (elBatchExportOverlay) {
  elBatchExportOverlay.addEventListener("wheel", swallowWheelEvent, { passive: false });
  elBatchExportOverlay.addEventListener("click", (e) => {
    if (e.target === elBatchExportOverlay) hideBatchExportOverlay();
  });
}
if (elExportOverlay) {
  elExportOverlay.addEventListener("wheel", swallowWheelEvent, { passive: false });
}
if (elBatchExportProfileList) {
  elBatchExportProfileList.addEventListener("wheel", onWheelScrollInsideContainer, { passive: false });
}
if (elExportCheckList) {
  elExportCheckList.addEventListener("wheel", onWheelScrollInsideContainer, { passive: false });
}

elBtnExportSelected.addEventListener("click", async () => {
  const profile = profiles.find(p => p.id === activeProfileId);
  if (!profile) return;

  const checkboxes = elExportCheckList.querySelectorAll("input[type='checkbox']:checked");
  const selectedIds = new Set();
  checkboxes.forEach(cb => selectedIds.add(cb.dataset.subId));

  const selected = profile.subProfiles.filter(sp => selectedIds.has(sp.id));
  if (selected.length === 0) {
    showStatus("Selecione pelo menos uma variante.", "error");
    return;
  }

  hideExportOverlay();
  await processSelectedSubs(profile, selected);
});

if (elBtnBatchExportSelected) {
  elBtnBatchExportSelected.addEventListener("click", async () => {
    const selections = collectBatchSelections();
    if (selections.length === 0) {
      showStatus("Selecione pelo menos uma variante para exportar em lote.", "error");
      return;
    }

    const rawTagValue = elBatchExportTagFilter ? elBatchExportTagFilter.value : "";
    const normalizedTagValue = normalizeProductTagValue(rawTagValue);
    const normalizedBaseName = normalizeExportNamePart(normalizedTagValue);
    if (!normalizedBaseName) {
      setBatchTagFilterError("Tag do produto e obrigatoria.");
      if (elBatchExportTagFilter) elBatchExportTagFilter.focus();
      return;
    }
    if (elBatchExportTagFilter) elBatchExportTagFilter.value = normalizedTagValue;
    setBatchTagFilterError("");

    const namingOptions = {
      mode: "batchCustom",
      baseName: normalizedTagValue
    };

    hideBatchExportOverlay();
    await processBatchSelections(selections, namingOptions);
  });
}

// ============================================================
//  SEÇÃO 16 — EXPORTAR / IMPORTAR PERFIS
// ============================================================

async function exportProfiles() {
  try {
    const file = await localFS.getFileForSaving("config-profiles.json", {
      types: ["json"]
    });
    if (!file) return;

    const payload = {
      version: 2,
      profiles,
      groups: profileGroups
    };
    const json = JSON.stringify(payload, null, 2);
    await file.write(json, { format: uxpfs.formats.utf8 });
    showStatus(`Perfis exportados com sucesso.`, "success");
  } catch (e) {
    console.error("[Exporter] Erro ao exportar:", e);
    showStatus(`Erro ao exportar: ${e.message}`, "error");
  }
}
async function importProfiles() {
  try {
    const files = await localFS.getFileForOpening({
      types: ["json"]
    });
    if (!files) return;

    const file = Array.isArray(files) ? files[0] : files;
    const content = await file.read({ format: uxpfs.formats.utf8 });
    const importedRaw = JSON.parse(content);

    const importedProfiles = Array.isArray(importedRaw)
      ? importedRaw
      : (importedRaw && Array.isArray(importedRaw.profiles) ? importedRaw.profiles : null);
    const importedGroups = (importedRaw && Array.isArray(importedRaw.groups))
      ? importedRaw.groups
      : [];

    if (!Array.isArray(importedProfiles) || importedProfiles.length === 0) {
      showStatus("Arquivo invalido: nenhum perfil encontrado.", "error");
      return;
    }

    // Migrar perfis importados
    importedProfiles.forEach(p => {
      if (!p.subProfiles) {
        const sp = { ...p, id: generateId(), label: "Padrao" };
        delete sp.subProfiles;
        migrateSubProfile(sp);
        p.subProfiles = [sp];
        delete p.width; delete p.height; delete p.padding;
        delete p.bgMode; delete p.bgColor; delete p.productLayer;
        delete p.scaleMode; delete p.scaleValue;
        delete p.anchorH; delete p.anchorV; delete p.offsetX; delete p.offsetY;
        delete p.knownLayers; delete p.visibleLayers;
        delete p.whiteBackground;
      } else {
        p.subProfiles.forEach(sp => migrateSubProfile(sp));
      }
    });

    profiles = importedProfiles;
    profileGroups = importedGroups;
    const synced = reconcileProfilesAndGroups(profiles, profileGroups);
    profileGroups = synced.groups;

    saveProfiles(profiles);
    saveProfileGroups(profileGroups);

    activeProfileId = profiles.length > 0 ? profiles[0].id : null;
    activeGroupId = null;
    if (activeProfileId && profiles[0] && profiles[0].groupId && getGroupById(profiles[0].groupId)) {
      activeGroupId = profiles[0].groupId;
    }

    renderProfileList();
    showStatus(`${importedProfiles.length} perfil(is) importado(s) com sucesso.`, "success");
  } catch (e) {
    console.error("[Exporter] Erro ao importar:", e);
    showStatus(`Erro ao importar: ${e.message}`, "error");
  }
}
// ============================================================
//  SEÇÃO 17 — INICIALIZAÇÃO + FLYOUT MENU
// ============================================================

entrypoints.setup({
  panels: {
    exporterPanel: {
      show() {},
      menuItems: [
        { id: "exportProfiles", label: "Exportar Perfis" },
        { id: "importProfiles", label: "Importar Perfis" }
      ],
      invokeMenu(menuId) {
        if (menuId === "exportProfiles") exportProfiles();
        if (menuId === "importProfiles") importProfiles();
      }
    }
  }
});

// Desabilitar scroll nos inputs numéricos
document.addEventListener("wheel", (e) => {
  if (e.target.type === "number") {
    e.target.blur();
    e.preventDefault();
    e.stopPropagation();
  }
}, { capture: true });

// Enquanto os modais de exportacao estiverem abertos, evita atalhos do host.
document.addEventListener("keydown", trapHostShortcutsWhileExportOverlayOpen, { capture: true });
document.addEventListener("keypress", trapHostShortcutsWhileExportOverlayOpen, { capture: true });
document.addEventListener("keyup", trapHostShortcutsWhileExportOverlayOpen, { capture: true });

renderProfileList();
showView("list");
renderFooterVersion();




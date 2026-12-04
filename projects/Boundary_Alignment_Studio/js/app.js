/**
 * Boundary Alignment Studio - Main Application Controller
 * Features:
 * - Prominent Interchange / Swap button
 * - Persistence across page refresh (localStorage)
 * - Modern ON / OFF toggle switch buttons in Step 3 (no tick boxes)
 * - Adjusted layers default to OFF so user can toggle ON to inspect
 * - Multiple Adjusted Layers support: Interchanging and editing preserves old adjusted layers and creates new ones
 * - 100% Lag-free & hang-free
 */

const App = {
    map: null,
    baseLayers: {},
    currentBaseLayer: null,
    currentBasemapKey: 'googleHybrid',

    // Storage Key
    STORAGE_KEY: 'tnfd_boundary_alignment_session_v2',

    // Core Layer State
    refData: null,
    refName: "Reference Layer",
    refVisible: true,
    refColor: "#10b981",

    targetData: null,
    targetName: "Target Layer",
    targetVisible: true,
    targetColor: "#ef4444",

    // Track role changes to know when to start a new adjusted layer
    hasInterchangedSinceLastEdit: false,

    // Adjusted Layers List: Array of { id, name, color, visible, data, sourceTargetName }
    adjustedLayers: [],

    // Undo Stack for true step-by-step sequential move undo
    undoStack: [],

    // Leaflet Layer Groups
    layerGroups: {
        ref: null,
        target: null,
        preview: null,
        snap: null,
        adjustedMap: {} // id -> L.layerGroup
    },

    // Precision Loupe HUD Mini-Map
    loupeMap: null,
    loupeBaseLayer: null,
    loupeRefGroup: null,
    loupeTargetGroup: null,
    loupeCursorGroup: null,

    // Point Picking & Precision Snapping
    activeTool: 'none',
    pointA: null,
    pointB: null,
    selectedPointId: null,
    hoverValidTargetPoint: null,
    hoverNearestRefPoint: null,

    // Manual Snapping Session & Vertex Editor: { refLayer, targetLayer, workingRing, ... }
    manualSnapSession: null,
    snappingEditor: null,

    init: async function() {
        this.initMap();
        this.initLayerGroups();
        this.initEventListeners();

        // Restore state across page refreshes (localStorage + IndexedDB)
        const restored = await this.loadFromStorage();
        if (restored) {
            this.renderRefLayer();
            this.renderTargetLayer();
            this.renderAllAdjustedLayers();
            this.updateStep3UI();
            this.fitBoundsIfReady();
            this.showToast("Restored your previous boundary session (saved across refresh).", "info");
        } else {
            this.updateStep3UI();
        }
        this.updateUndoButtonsState();
    },

    initMap: function() {
        this.map = L.map('map', {
            center: [10.05, 77.58],
            zoom: 11,
            zoomControl: false,
            attributionControl: false,
            preferCanvas: true
        });
        this.canvasRenderer = L.canvas({ padding: 0.5, tolerance: 10 });

        L.control.zoom({ position: 'topright' }).addTo(this.map);

        // 100% Free, High-Resolution Basemaps (No API Keys required, No Watermarks, Never Blocked)
        this.baseLayers = {
            'googleHybrid': L.tileLayer('https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', { maxZoom: 22 }),
            'googleSatellite': L.tileLayer('https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { maxZoom: 22 }),
            'googleRoadmap': L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', { maxZoom: 22 }),
            'googleTerrain': L.tileLayer('https://mt1.google.com/vt/lyrs=p&x={x}&y={y}&z={z}', { maxZoom: 22 }),
            'esriSatellite': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 18, maxZoom: 22 }),
            'esriTopo': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 18, maxZoom: 22 }),
            'esriStreet': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 18, maxZoom: 22 }),
            'osmStandard': L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 22 })
        };

        // Restore saved basemap choice from localStorage across refresh
        let savedBasemap = localStorage.getItem('boundary_alignment_basemap') || 'googleHybrid';
        if (savedBasemap === 'esriDark' || savedBasemap === 'esriLight' || savedBasemap === 'cartoPositron' || !this.baseLayers[savedBasemap]) {
            savedBasemap = 'googleHybrid';
            try { localStorage.setItem('boundary_alignment_basemap', 'googleHybrid'); } catch (e) {}
        }
        this.currentBasemapKey = savedBasemap;
        this.currentBaseLayer = this.baseLayers[this.currentBasemapKey];
        this.currentBaseLayer.addTo(this.map);

        // Sync dropdown if DOM already has it
        const select = document.getElementById('select-basemap');
        if (select) {
            select.value = this.currentBasemapKey;
        }

        this.map.on('click', (e) => this.onMapClick(e));
        this.map.on('mousemove', (e) => this.onMapMouseMove(e));
        this.map.on('moveend', () => {
            if (this.snappingEditor) {
                clearTimeout(this._snapRenderTimer);
                this._snapRenderTimer = setTimeout(() => {
                    this.renderSnappingEditor();
                }, 80);
            }
        });
    },

    initLayerGroups: function() {
        this.layerGroups.ref = L.layerGroup().addTo(this.map);
        this.layerGroups.target = L.layerGroup().addTo(this.map);
        this.layerGroups.preview = L.layerGroup().addTo(this.map);
        this.layerGroups.snap = L.layerGroup().addTo(this.map);
        this.layerGroups.intersections = L.layerGroup().addTo(this.map);
        this.layerGroups.vertexEditor = L.layerGroup().addTo(this.map);
    },

    setBasemap: function(key) {
        if (!this.baseLayers[key]) {
            key = 'googleHybrid';
        }
        if (this.currentBaseLayer) this.map.removeLayer(this.currentBaseLayer);
        this.currentBasemapKey = key;
        this.currentBaseLayer = this.baseLayers[key];
        this.currentBaseLayer.addTo(this.map);

        // Persist basemap choice independently in localStorage
        try {
            localStorage.setItem('boundary_alignment_basemap', key);
        } catch (e) {
            console.warn("Could not save basemap to localStorage", e);
        }

        // Sync dropdown element
        const select = document.getElementById('select-basemap');
        if (select && select.value !== key) {
            select.value = key;
        }

        // Sync loupe basemap
        if (this.loupeMap) {
            if (this.loupeBaseLayer) this.loupeMap.removeLayer(this.loupeBaseLayer);
            this.loupeBaseLayer = L.tileLayer(this.baseLayers[key]._url, {
                maxZoom: 22,
                maxNativeZoom: this.baseLayers[key].options.maxNativeZoom || 20
            }).addTo(this.loupeMap);
        }
    },

    // =========================================================================
    // PERSISTENCE (LocalStorage + IndexedDB across refresh)
    // =========================================================================
    openDB: function() {
        return new Promise((resolve) => {
            if (!window.indexedDB) return resolve(null);
            try {
                const req = indexedDB.open('BoundaryStudioDB', 1);
                req.onupgradeneeded = function(e) {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains('sessions')) {
                        db.createObjectStore('sessions');
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (e) {
                resolve(null);
            }
        });
    },

    saveToIndexedDB: async function(state) {
        try {
            const db = await this.openDB();
            if (!db) return;
            const tx = db.transaction('sessions', 'readwrite');
            const store = tx.objectStore('sessions');
            store.put(state, 'current_session');
        } catch (e) {
            console.warn("IndexedDB save error", e);
        }
    },

    loadFromIndexedDB: async function() {
        try {
            const db = await this.openDB();
            if (!db) return null;
            return new Promise((resolve) => {
                const tx = db.transaction('sessions', 'readonly');
                const store = tx.objectStore('sessions');
                const req = store.get('current_session');
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            });
        } catch (e) {
            return null;
        }
    },

    saveToStorage: function() {
        // Prevent saving if no files are loaded
        if (!this.refData && !this.targetData && (!this.adjustedLayers || this.adjustedLayers.length === 0)) {
            return;
        }

        const state = {
            refData: this.refData,
            refName: this.refName,
            refVisible: this.refVisible,
            refColor: this.refColor,

            targetData: this.targetData,
            targetName: this.targetName,
            targetVisible: this.targetVisible,
            targetColor: this.targetColor,

            hasInterchangedSinceLastEdit: this.hasInterchangedSinceLastEdit,
            adjustedLayers: this.adjustedLayers
        };

        // 1. Try saving to localStorage only if payload is < 2.5 MB to avoid freezing main thread on state boundaries
        try {
            const jsonStr = JSON.stringify(state);
            if (jsonStr.length < 2500000) {
                localStorage.setItem(this.STORAGE_KEY, jsonStr);
            } else {
                localStorage.removeItem(this.STORAGE_KEY);
            }
        } catch (e) {
            console.warn("localStorage quota exceeded or skipped for large dataset; saved via IndexedDB...", e);
        }

        // 2. Always save to IndexedDB (asynchronous, non-blocking, handles 500MB+)
        this.saveToIndexedDB(state);
    },

    loadFromStorage: async function() {
        let state = null;

        // 1. Check localStorage first
        try {
            const raw = localStorage.getItem(this.STORAGE_KEY);
            if (raw) {
                state = JSON.parse(raw);
            }
        } catch (e) {
            console.warn("localStorage parse error, will try IndexedDB", e);
        }

        // 2. If nothing in localStorage or incomplete, check IndexedDB
        if (!state || (!state.refData && !state.targetData)) {
            const idbState = await this.loadFromIndexedDB();
            if (idbState && (idbState.refData || idbState.targetData)) {
                state = idbState;
            }
        }

        if (!state) return false;

        if (state.refData) this.refData = FileHandler.standardizeGeoJSON(state.refData, state.refName || "Reference");
        if (state.refName) this.refName = state.refName;
        if (typeof state.refVisible === 'boolean') this.refVisible = state.refVisible;
        if (state.refColor) this.refColor = state.refColor;

        if (state.targetData) this.targetData = FileHandler.standardizeGeoJSON(state.targetData, state.targetName || "Target");
        if (state.targetName) this.targetName = state.targetName;
        if (typeof state.targetVisible === 'boolean') this.targetVisible = state.targetVisible;
        if (state.targetColor) this.targetColor = state.targetColor;

        this.hasInterchangedSinceLastEdit = !!state.hasInterchangedSinceLastEdit;

        if (Array.isArray(state.adjustedLayers)) {
            this.adjustedLayers = state.adjustedLayers.map(layer => {
                if (layer.data) {
                    layer.data = FileHandler.standardizeGeoJSON(layer.data, layer.name);
                }
                return layer;
            });
        }

        this.updateHeaderBadges();
        return !!(this.refData || this.targetData);
    },

    clearAllData: async function() {
        if (!confirm("Start fresh? This will remove loaded layers and all adjustments.")) return;

        localStorage.removeItem(this.STORAGE_KEY);
        try {
            const db = await this.openDB();
            if (db) {
                const tx = db.transaction('sessions', 'readwrite');
                tx.objectStore('sessions').delete('current_session');
            }
        } catch (e) {}

        this.refData = null;
        this.refName = "Reference Layer";
        this.targetData = null;
        this.targetName = "Target Layer";
        this.adjustedLayers = [];
        this.hasInterchangedSinceLastEdit = false;

        this.layerGroups.ref.clearLayers();
        this.layerGroups.target.clearLayers();
        this.layerGroups.preview.clearLayers();

        Object.values(this.layerGroups.adjustedMap).forEach(lg => {
            this.map.removeLayer(lg);
        });
        this.layerGroups.adjustedMap = {};

        this.clearPoints();
        this.updateHeaderBadges();
        this.updateStep3UI();
        this.showToast("All layers cleared. You can load new files now.", "info");
    },

    // =========================================================================
    // LAYER INGESTION & ROLES
    // =========================================================================
    setReferenceData: function(fc, name) {
        this.refData = fc;
        this.refName = name || "Reference Layer";
        this.refVisible = true;

        GeometryAligner.clearCache();
        this.computeIntersections();

        this.updateHeaderBadges();
        this.renderRefLayer();
        this.updateStep3UI();
        this.fitBoundsIfReady();
        this.saveToStorage();
        this.showToast(`Reference layer "${this.refName}" loaded.`, 'success');
    },

    setTargetData: function(fc, name) {
        this.targetData = JSON.parse(JSON.stringify(fc));
        this.targetName = name || "Target Layer";
        this.targetVisible = true;

        GeometryAligner.clearCache();
        this.computeIntersections();

        this.updateHeaderBadges();
        this.renderTargetLayer();
        this.updateStep3UI();
        this.fitBoundsIfReady();
        this.saveToStorage();
        this.showToast(`Target layer "${this.targetName}" loaded.`, 'success');
    },

    updateHeaderBadges: function() {
        const refEl = document.getElementById('badge-ref-info');
        if (refEl) {
            refEl.textContent = this.refData 
                ? `${this.refName} (${this.refData.features.length} features)`
                : "No file loaded yet";
        }

        const targetEl = document.getElementById('badge-target-info');
        if (targetEl) {
            targetEl.textContent = this.targetData 
                ? `${this.targetName} (${this.targetData.features.length} features)`
                : "No file loaded yet";
        }
    },

    fitBoundsIfReady: function() {
        const fc = this.targetData || this.refData;
        if (fc && fc.features && fc.features.length > 0) {
            try {
                const bbox = turf.bbox(fc);
                this.map.fitBounds([[bbox[1], bbox[0]], [bbox[3], bbox[2]]], { padding: [50, 50] });
            } catch (e) {}
        }
    },

    // =========================================================================
    // INTERCHANGE / SWAP ROLES
    // =========================================================================
    swapRoles: function() {
        if (!this.refData || !this.targetData) {
            this.showToast("Please load both Reference and Target layers before swapping.", "warning");
            return;
        }

        // Swap Reference and Target in memory
        const tempFC = this.refData;
        const tempName = this.refName;

        this.refData = this.targetData;
        this.refName = this.targetName;

        this.targetData = tempFC;
        this.targetName = tempName;

        // Mark that user has interchanged roles!
        // Next adjustment will create a new separate 2nd Adjusted Layer instead of modifying layer 1!
        this.hasInterchangedSinceLastEdit = true;

        GeometryAligner.clearCache();
        this.computeIntersections();

        this.updateHeaderBadges();
        this.renderRefLayer();
        this.renderTargetLayer();
        this.updateStep3UI();
        this.clearPoints();
        this.saveToStorage();

        this.showToast(`⇄ Interchanged! Now "${this.refName}" is Reference (Green), and "${this.targetName}" is Target (Red).`, "info");
    },

    // =========================================================================
    // RENDERING: REFERENCE & TARGET
    // =========================================================================
    renderRefLayer: function() {
        this.layerGroups.ref.clearLayers();
        if (!this.refData || !this.refVisible) return;

        const l = L.geoJSON(GeometryAligner.densifyGeodesicFC(this.refData, 2000), {
            renderer: this.canvasRenderer,
            style: {
                color: this.refColor,
                weight: 4,
                opacity: 0.95,
                fillColor: this.refColor,
                fillOpacity: 0.05,
                lineCap: 'round',
                lineJoin: 'round'
            },
            onEachFeature: (f, layer) => {
                const name = f.properties && (f.properties.name || f.properties.NAME || "Reference Boundary");
                layer.bindTooltip(`<strong>${name}</strong><br><span style="color:${this.refColor};font-weight:bold;">Reference (Master Line)</span>`);
            }
        });
        this.layerGroups.ref.addLayer(l);
        this.syncLoupeLayers();
        this.renderIntersections();
    },

    renderTargetLayer: function() {
        this.layerGroups.target.clearLayers();
        if (!this.targetData || !this.targetVisible) {
            this.renderIntersections();
            return;
        }

        const l = L.geoJSON(GeometryAligner.densifyGeodesicFC(this.targetData, 2000), {
            renderer: this.canvasRenderer,
            style: {
                color: this.targetColor,
                weight: 3.5,
                opacity: 0.85,
                dashArray: '5, 5',
                fillColor: this.targetColor,
                fillOpacity: 0.03,
                lineCap: 'round',
                lineJoin: 'round'
            },
            onEachFeature: (f, layer) => {
                const name = f.properties && (f.properties.name || f.properties.NAME || "Target Boundary");
                layer.bindTooltip(`<strong>${name}</strong><br><span style="color:${this.targetColor};font-weight:bold;">Original Target (Old Line)</span>`);
            }
        });
        this.layerGroups.target.addLayer(l);
        this.syncLoupeLayers();
        this.renderIntersections();
    },

    getActiveTargetFC: function() {
        if (this.snappingEditor) {
            return this.snappingEditor.targetLayer.data;
        }
        // If an adjusted layer is currently visible, prioritize the latest visible adjusted layer
        const visibleAdj = [...this.adjustedLayers].reverse().find(l => l.visible);
        if (visibleAdj) {
            return visibleAdj.data;
        }
        // If adjusted layers exist, return the latest adjusted layer so multi-part edits accumulate
        if (this.adjustedLayers && this.adjustedLayers.length > 0) {
            return this.adjustedLayers[this.adjustedLayers.length - 1].data;
        }
        // Fallback to original targetData if no adjustments exist yet
        return this.targetData;
    },

    getActiveRefFC: function() {
        if (this.snappingEditor) {
            return this.snappingEditor.refLayer.data;
        }
        return this.refData;
    },

    isLayerVisible: function(id) {
        if (id === 'ref') return this.refVisible;
        if (id === 'target') return this.targetVisible;
        const adj = this.adjustedLayers.find(a => a.id === id);
        return adj ? adj.visible : false;
    },

    getClickToleranceMeters: function(lat) {
        const zoom = (this.map && this.map.getZoom()) || 12;
        const metersPerPixel = (40075016.686 * Math.cos((lat || 10) * Math.PI / 180)) / Math.pow(2, zoom + 8);
        return Math.max(50, metersPerPixel * 30);
    },

    computeIntersectionsBetween: function(fc1, fc2) {
        if (!fc1 || !fc2) return [];
        try {
            const rings1 = GeometryAligner.extractAllRingsFromFC(fc1);
            const rings2 = GeometryAligner.extractAllRingsFromFC(fc2);
            const inters = [];

            for (let i = 0; i < rings1.length; i++) {
                const r1 = rings1[i];
                const b1 = r1.bbox;
                for (let j = 0; j < rings2.length; j++) {
                    const r2 = rings2[j];
                    const b2 = r2.bbox;

                    // Quick Bounding Box test (expanded by 0.002 deg)
                    if (b1[2] < b2[0] - 0.002 || b1[0] > b2[2] + 0.002 ||
                        b1[3] < b2[1] - 0.002 || b1[1] > b2[3] + 0.002) {
                        continue;
                    }

                    const found = GeometryAligner.getIntersections(r1.ring, r2.ring);
                    found.forEach(ipt => {
                        if (!inters.some(p => GeometryAligner.distanceMeters(p, ipt) < 1.0)) {
                            inters.push(ipt);
                        }
                    });
                }
            }
            return inters;
        } catch (e) {
            console.warn("Intersection compute error:", e);
            return [];
        }
    },

    computeIntersections: function() {
        if (!this.targetData || !this.refData) {
            this.cachedIntersections = [];
            return;
        }

        // STRICT: Intersections are strictly between Original Target (Red) and Reference (Green)
        this.cachedIntersections = this.computeIntersectionsBetween(this.targetData, this.refData);
    },

    renderIntersections: function() {
        if (!this.layerGroups.intersections) return;
        this.layerGroups.intersections.clearLayers();

        // 1. In manual snapping mode: NEVER show intersections!
        if (this.snappingEditor) return;

        // 2. STRICT: Only show intersections when BOTH Reference (Green) AND Original Target (Red) are visible ON!
        // When Red is OFF, or when Blue is OFF, NO intersection points appear on the green layer!
        if (!this.refVisible || !this.targetVisible || !this.targetData || !this.refData) return;

        if (!this.cachedIntersections) {
            this.computeIntersections();
        }

        const inters = this.cachedIntersections || [];
        const isDense = inters.length > 50;

        inters.forEach((ipt) => {
            if (isDense) {
                // Red-Green intersection markers: Amber circle with red outline (NOT blue)
                const marker = L.circleMarker([ipt[1], ipt[0]], {
                    renderer: this.canvasRenderer,
                    radius: 5,
                    color: '#ef4444',
                    weight: 2,
                    fillColor: '#f59e0b',
                    fillOpacity: 0.95
                });
                marker.bindTooltip(`<strong>Red ✕ Green Intersection</strong><br><span style="color:#f59e0b;font-size:11px;">Click to lock Point ${this.activeTool === 'pickB' ? 'B' : 'A'} (0.0 m exact)</span>`);
                marker.on('click', (e) => {
                    L.DomEvent.stopPropagation(e);
                    this.handleIntersectionClick(ipt);
                });
                this.layerGroups.intersections.addLayer(marker);
            } else {
                const icon = L.divIcon({
                    className: 'intersection-node',
                    html: `<div style="background:#ef4444;color:#ffffff;font-weight:900;font-size:11px;border:2px solid #f59e0b;border-radius:50%;width:20px;height:20px;display:flex;align-items:center;justify-content:center;box-shadow:0 0 8px rgba(239,68,68,0.7);cursor:pointer;" title="Red ✕ Green Intersection (Click to lock as Point A / B)">✕</div>`,
                    iconSize: [20, 20],
                    iconAnchor: [10, 10]
                });
                const marker = L.marker([ipt[1], ipt[0]], { icon: icon, zIndexOffset: 1000 });
                marker.bindTooltip(`<strong>Red ✕ Green Intersection</strong><br><span style="color:#f59e0b;font-size:11px;">Click to lock Point ${this.activeTool === 'pickB' ? 'B' : 'A'} (0.0 m exact)</span>`);
                marker.on('click', (e) => {
                    L.DomEvent.stopPropagation(e);
                    this.handleIntersectionClick(ipt);
                });
                this.layerGroups.intersections.addLayer(marker);
            }
        });
    },

    handleIntersectionClick: function(ipt) {
        this.handlePointPlacement(ipt);
    },

    // =========================================================================
    // RENDERING: ADJUSTED LAYERS (1, 2, ...)
    // =========================================================================
    renderAdjustedLayer: function(layerObj) {
        if (!this.layerGroups.adjustedMap[layerObj.id]) {
            this.layerGroups.adjustedMap[layerObj.id] = L.layerGroup().addTo(this.map);
        }
        const lg = this.layerGroups.adjustedMap[layerObj.id];
        lg.clearLayers();

        if (!layerObj.visible || !layerObj.data) return;

        const l = L.geoJSON(GeometryAligner.densifyGeodesicFC(layerObj.data, 2000), {
            renderer: this.canvasRenderer,
            style: {
                color: layerObj.color,
                weight: 4,
                opacity: 0.95,
                fillColor: layerObj.color,
                fillOpacity: 0.12,
                lineCap: 'round',
                lineJoin: 'round'
            },
            onEachFeature: (f, layer) => {
                const name = f.properties && (f.properties.name || f.properties.NAME || layerObj.name);
                layer.bindTooltip(`<strong>${name}</strong><br><span style="color:${layerObj.color};font-weight:bold;">${layerObj.name} (100% Coincident)</span>`);
            }
        });
        lg.addLayer(l);
    },

    renderAllAdjustedLayers: function() {
        this.adjustedLayers.forEach(l => this.renderAdjustedLayer(l));
    },

    // =========================================================================
    // PRECISION LOUPE HUD (TOP-RIGHT ZOOM VIEWPORT)
    // =========================================================================
    initLoupeMap: function() {
        const loupeEl = document.getElementById('loupe-map');
        if (!loupeEl || this.loupeMap) return;

        try {
            this.loupeMap = L.map('loupe-map', {
                center: [10.05, 77.58],
                zoom: 19,
                zoomControl: false,
                attributionControl: false,
                dragging: false,
                touchZoom: false,
                scrollWheelZoom: false,
                doubleClickZoom: false,
                boxZoom: false,
                keyboard: false
            });

            this.loupeBaseLayer = L.tileLayer('https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}', { maxZoom: 22 }).addTo(this.loupeMap);
            this.loupeRefGroup = L.layerGroup().addTo(this.loupeMap);
            this.loupeTargetGroup = L.layerGroup().addTo(this.loupeMap);
            this.loupeCursorGroup = L.layerGroup().addTo(this.loupeMap);
            this.syncLoupeLayers();
        } catch (e) {
            console.warn("Loupe init warning:", e);
        }
    },

    syncLoupeLayers: function() {
        if (!this.loupeMap) return;
        if (this.loupeRefGroup) {
            this.loupeRefGroup.clearLayers();
            if (this.refData && this.refVisible) {
                this.loupeRefGroup.addLayer(L.geoJSON(this.refData, {
                    style: { color: this.refColor, weight: 4, opacity: 0.95 }
                }));
            }
        }
        if (this.loupeTargetGroup) {
            this.loupeTargetGroup.clearLayers();
            if (this.targetData && this.targetVisible) {
                this.loupeTargetGroup.addLayer(L.geoJSON(this.targetData, {
                    style: { color: this.targetColor, weight: 3.5, opacity: 0.9, dashArray: '4, 4' }
                }));
            }
        }
    },

    updateLoupeHUD: function(centerPt, isSnapped, distMeters, label, color) {
        const hud = document.getElementById('precision-loupe-hud');
        if (!hud) return;

        if (!this.loupeMap) {
            this.initLoupeMap();
        }

        if (this.loupeMap && centerPt) {
            const currentMainZoom = this.map ? this.map.getZoom() : 16;
            const loupeZoom = Math.min(21, Math.max(currentMainZoom + 3, 19));
            this.loupeMap.setView([centerPt[1], centerPt[0]], loupeZoom, { animate: false });
            this.loupeMap.invalidateSize();
        }

        const coordsEl = document.getElementById('loupe-coords');
        const distEl = document.getElementById('loupe-distance');
        const statusEl = document.getElementById('loupe-snap-status');

        if (coordsEl && centerPt) {
            coordsEl.textContent = `${centerPt[1].toFixed(5)}, ${centerPt[0].toFixed(5)}`;
        }

        if (statusEl) {
            if (isSnapped) {
                statusEl.textContent = label || "Snapped";
                if (label && label.includes('Intersection')) {
                    statusEl.className = "text-[9.5px] font-bold px-2 py-0.5 rounded bg-cyan-500/25 text-cyan-300 border border-cyan-400/40";
                } else if (label && label.includes('Reference')) {
                    statusEl.className = "text-[9.5px] font-bold px-2 py-0.5 rounded bg-emerald-500/25 text-emerald-300 border border-emerald-400/40";
                } else {
                    statusEl.className = "text-[9.5px] font-bold px-2 py-0.5 rounded bg-rose-500/25 text-rose-300 border border-rose-400/40";
                }
            } else {
                statusEl.textContent = "Seeking Boundary / Intersection...";
                statusEl.className = "text-[9.5px] font-bold px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-400/30";
            }
        }

        if (distEl) {
            if (isSnapped) {
                distEl.textContent = `0.0 m (Locked)`;
                distEl.className = "text-emerald-400 font-bold shrink-0";
            } else {
                distEl.textContent = `${distMeters.toFixed(1)} m away`;
                distEl.className = "text-amber-400 font-bold shrink-0";
            }
        }
    },

    // =========================================================================
    // POINT PICKING (ALLOWS INTERSECTION, TARGET RED, AND REFERENCE GREEN)
    // =========================================================================
    setTool: function(tool) {
        this.activeTool = tool;

        document.getElementById('btn-pick-a')?.classList.toggle('ring-2', tool === 'pickA');
        document.getElementById('btn-pick-a')?.classList.toggle('ring-amber-400', tool === 'pickA');
        document.getElementById('btn-pick-b')?.classList.toggle('ring-2', tool === 'pickB');
        document.getElementById('btn-pick-b')?.classList.toggle('ring-amber-400', tool === 'pickB');
        document.getElementById('btn-add-point')?.classList.toggle('ring-2', tool === 'addPoint');
        document.getElementById('btn-add-point')?.classList.toggle('ring-emerald-400', tool === 'addPoint');

        const mapEl = document.getElementById('map');
        const hud = document.getElementById('precision-loupe-hud');

        if (tool === 'pickA' || tool === 'pickB' || tool === 'addPoint') {
            mapEl.style.cursor = 'crosshair';
            hud?.classList.add('active');
            this.initLoupeMap();
            this.syncLoupeLayers();
            const targetName = this.manualSnapSession ? this.manualSnapSession.targetLayer.name : "Target line";
            if (tool === 'addPoint') {
                this.showToast(`Click anywhere on or between the two layers to add a snap point.`, "info");
            } else {
                const targetLetter = tool === 'pickA' ? 'A' : 'B';
                this.showToast(`Click on ${targetName} or between the 2 layers to place Point ${targetLetter}.`, "info");
            }

            // On mobile, auto-collapse sidebar so full map is visible for picking
            if (window.innerWidth < 768) {
                this.toggleSidebar(false);
            }
        } else {
            mapEl.style.cursor = '';
            hud?.classList.remove('active');
            this.hoverValidTargetPoint = null;
            this.hoverNearestRefPoint = null;
            if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();
        }
    },

    getClosestRing: function(fc, pt) {
        if (!fc || !fc.features || fc.features.length === 0) return null;
        let bestRing = null;
        let minD = Infinity;
        for (let i = 0; i < fc.features.length; i++) {
            const rInfo = GeometryAligner.getExteriorRing(fc.features[i], pt);
            if (rInfo && rInfo.ring) {
                const snap = GeometryAligner.snapToRing(rInfo.ring, pt, 50000);
                if (snap && snap.distMeters < minD) {
                    minD = snap.distMeters;
                    bestRing = rInfo.ring;
                }
            }
        }
        return bestRing;
    },

    onMapMouseMove: function(e) {
        if (this.activeTool !== 'pickA' && this.activeTool !== 'pickB' && this.activeTool !== 'addPoint') {
            if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();
            return;
        }

        const lng = e.latlng.lng;
        const lat = e.latlng.lat;

        // Drop redundant mouse events while frame is rendering
        if (this._mouseMoveRaf) return;

        this._mouseMoveRaf = requestAnimationFrame(() => {
            this._mouseMoveRaf = null;
            this.handleMouseMoveThrottled(lng, lat);
        });
    },

    findTargetSnapPoint: function(cursorPt, lat) {
        if (!this.targetData && (!this.adjustedLayers || this.adjustedLayers.length === 0)) {
            return null;
        }

        const tol = this.getClickToleranceMeters(lat || cursorPt[1]);

        // 1. Check exact intersection ONLY within a tight radius (< 35m)
        // This ensures clicking on the red line anywhere between intersections is NOT overridden!
        let bestInter = null;
        let minInterDist = Infinity;
        const interTol = Math.min(35, Math.max(15, tol * 0.35));
        if (this.cachedIntersections && this.cachedIntersections.length > 0) {
            for (let i = 0; i < this.cachedIntersections.length; i++) {
                const ipt = this.cachedIntersections[i];
                const d = GeometryAligner.distanceMeters(ipt, cursorPt);
                if (d <= interTol && d < minInterDist) {
                    minInterDist = d;
                    bestInter = ipt;
                }
            }
        }

        // 2. Candidate Target layers:
        // Always prioritize the active Adjusted Layer (Blue line) FIRST so that sequential/cumulative edits are preserved!
        const candidateFCs = [];
        const visibleAdj = [...this.adjustedLayers].reverse().find(l => l.visible);
        if (visibleAdj && visibleAdj.data) {
            candidateFCs.push({
                fc: visibleAdj.data,
                color: visibleAdj.color || '#0284c7',
                label: visibleAdj.name
            });
        }
        if (this.targetData && this.targetVisible) {
            candidateFCs.push({
                fc: this.targetData,
                color: this.targetColor || '#ef4444',
                label: 'Red Target Line'
            });
        } else if (candidateFCs.length === 0 && this.targetData) {
            candidateFCs.push({
                fc: this.targetData,
                color: this.targetColor || '#ef4444',
                label: 'Red Target Line'
            });
        }

        let bestLineSnap = null;
        let minLineDist = Infinity;
        let bestColor = '#ef4444';
        let bestLabel = 'Red Target Line';

        const lineTolerance = Math.max(150, tol * 2.5);

        for (let c = 0; c < candidateFCs.length; c++) {
            const fc = candidateFCs[c].fc;
            if (!fc || !fc.features) continue;

            for (let f = 0; f < fc.features.length; f++) {
                const feat = fc.features[f];
                if (!feat || !feat.geometry) continue;

                const rings = GeometryAligner.extractAllRings(feat);
                for (let r = 0; r < rings.length; r++) {
                    const ring = rings[r].ring;
                    if (!ring || ring.length < 2) continue;

                    const snap = GeometryAligner.snapToRing(ring, cursorPt, lineTolerance);
                    if (snap && snap.distMeters < minLineDist) {
                        minLineDist = snap.distMeters;
                        bestLineSnap = snap.point;
                        bestColor = candidateFCs[c].color;
                        bestLabel = candidateFCs[c].label;
                    }
                }
            }
        }

        // Priority to exact intersection only if clicked directly within tight radius (< 35m)
        if (bestInter && minInterDist <= minLineDist + 5) {
            return {
                point: bestInter,
                distMeters: minInterDist,
                label: "Red ✕ Green Intersection",
                color: '#f59e0b',
                isIntersection: true
            };
        }

        // Snap to the Red Target Line anywhere between intersections!
        if (bestLineSnap && minLineDist <= lineTolerance) {
            return {
                point: bestLineSnap,
                distMeters: minLineDist,
                label: bestLabel,
                color: bestColor,
                isIntersection: false
            };
        }

        return null;
    },

    handleMouseMoveThrottled: function(lng, lat) {
        if (this.snappingEditor) {
            if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();
            return;
        }

        if (this.activeTool !== 'pickA' && this.activeTool !== 'pickB') {
            if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();
            return;
        }

        const cursorPt = [lng, lat];
        const snap = this.findTargetSnapPoint(cursorPt, lat);
        const mapEl = document.getElementById('map');

        if (snap) {
            this.hoverValidTargetPoint = snap.point;
            mapEl.style.cursor = 'crosshair';
            this.renderSnapIndicator(snap.point, snap.color, snap.label, this.activeTool === 'pickB' ? 'B' : 'A');
            this.updateLoupeHUD(snap.point, true, snap.distMeters, snap.label, snap.color);
        } else {
            this.hoverValidTargetPoint = null;
            mapEl.style.cursor = 'default';
            if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();
            this.updateLoupeHUD(cursorPt, false, 99.9, null, null);
        }
    },

    renderSnapIndicator: function(pt, color, label, letter) {
        if (!this.layerGroups.snap) return;
        this.layerGroups.snap.clearLayers();

        // 1. Draw precision circle ring on the map
        const snapCircle = L.circle([pt[1], pt[0]], {
            radius: 40,
            color: color || '#38bdf8',
            weight: 1.5,
            dashArray: '3, 4',
            fillColor: color || '#38bdf8',
            fillOpacity: 0.12,
            interactive: false
        });
        this.layerGroups.snap.addLayer(snapCircle);

        // 2. Hairline crosshair marker directly on the snap point
        const crosshairSvg = `
            <div class="precision-crosshair-icon">
                <svg width="22" height="22" viewBox="0 0 22 22" style="filter: drop-shadow(0 0 2px rgba(0,0,0,0.9));">
                    <circle cx="11" cy="11" r="3" fill="none" stroke="${color || '#ffffff'}" stroke-width="1.5"/>
                    <line x1="11" y1="0" x2="11" y2="7" stroke="${color || '#ffffff'}" stroke-width="1.5"/>
                    <line x1="11" y1="15" x2="11" y2="22" stroke="${color || '#ffffff'}" stroke-width="1.5"/>
                    <line x1="0" y1="11" x2="7" y2="11" stroke="${color || '#ffffff'}" stroke-width="1.5"/>
                    <line x1="15" y1="11" x2="22" y2="11" stroke="${color || '#ffffff'}" stroke-width="1.5"/>
                </svg>
            </div>`;

        const crosshairIcon = L.divIcon({
            className: 'custom-crosshair-marker',
            html: crosshairSvg,
            iconSize: [22, 22],
            iconAnchor: [11, 11]
        });

        const snapMarker = L.marker([pt[1], pt[0]], { icon: crosshairIcon, interactive: false });
        this.layerGroups.snap.addLayer(snapMarker);
    },

    onMapClick: function(e) {
        // 1. IN MANUAL SNAPPING MODE:
        // NEVER place Point A or Point B!
        if (this.snappingEditor) {
            if (this.snappingEditor.addVertexMode) {
                this.insertVertexAtClick(e.latlng);
            } else {
                if (this.snappingEditor.selectedVertex) {
                    this.snappingEditor.selectedVertex = null;
                    this.snappingEditor.selectedVertexIdx = null;
                    this.renderSnappingEditor();
                }
            }
            return;
        }

        // 2. NORMAL POINT A & POINT B MODE:
        // Seamless interaction: clicking on the Target line places Point A (then Point B) even if tool is 'none'!
        if (this.activeTool !== 'pickA' && this.activeTool !== 'pickB') {
            if (!this.pointA) {
                this.activeTool = 'pickA';
            } else if (!this.pointB) {
                this.activeTool = 'pickB';
            } else {
                // Both points set: clicking sets Point A to start a new section
                this.activeTool = 'pickA';
            }
        }

        const cursorPt = [e.latlng.lng, e.latlng.lat];
        const snap = this.findTargetSnapPoint(cursorPt, e.latlng.lat) || (this.hoverValidTargetPoint ? { point: this.hoverValidTargetPoint } : null);

        // If click is NOT on the target boundary or an intersection, notify user
        if (!snap || !snap.point) {
            this.showToast("Points A & B can be placed anywhere on the Red Target line or at an intersection.", "warning");
            return;
        }

        this.handlePointPlacement(snap.point);
    },

    handlePointPlacement: function(pickedPoint) {
        if (this.activeTool === 'pickA') {
            this.setPointA(pickedPoint);
            this.showToast("✓ Point A set! Now click Point B on the target line or between layers.", "info");
            this.setTool('pickB'); // Auto switch to B
        } else if (this.activeTool === 'pickB') {
            this.setPointB(pickedPoint);
            this.showToast("✓ Point B set! Ready to align.", "success");
            this.setTool('none');
            if (window.innerWidth < 768) {
                this.toggleSidebar(true);
            }
        } else if (this.activeTool === 'addPoint') {
            if (!this.pointA) {
                this.setPointA(pickedPoint);
                this.showToast("✓ Point added as Point A! Click again between layers to add Point B.", "info");
            } else if (!this.pointB) {
                this.setPointB(pickedPoint);
                this.showToast("✓ Point added as Point B! Ready to align.", "success");
                this.setTool('none');
                if (window.innerWidth < 768) {
                    this.toggleSidebar(true);
                }
            } else {
                const dA = GeometryAligner.distanceMeters(pickedPoint, this.pointA);
                const dB = GeometryAligner.distanceMeters(pickedPoint, this.pointB);
                if (dA <= dB) {
                    this.setPointA(pickedPoint);
                    this.showToast("✓ Updated Point A with new position.", "info");
                } else {
                    this.setPointB(pickedPoint);
                    this.showToast("✓ Updated Point B with new position.", "info");
                }
            }
        } else {
            // No tool active: fill whichever is not set
            if (!this.pointA) {
                this.setPointA(pickedPoint);
                this.showToast("✓ Point A set! Click again to set Point B.", "info");
                this.setTool('pickB');
            } else if (!this.pointB) {
                this.setPointB(pickedPoint);
                this.showToast("✓ Point B set! Ready to align.", "success");
            } else {
                this.setPointA(pickedPoint);
                this.showToast("✓ Point A moved. Click to set Point B.", "info");
                this.setTool('pickB');
            }
        }
    },

    selectPoint: function(pointId) {
        this.selectedPointId = pointId;
        this.updatePreviewMarkers();
        this.showToast(`Point ${pointId} selected. Press "Delete" on keyboard or click Del to remove.`, "info");
    },

    deleteSelectedPoint: function() {
        if (this.selectedPointId === 'A') {
            this.clearPointA();
            this.selectedPointId = null;
        } else if (this.selectedPointId === 'B') {
            this.clearPointB();
            this.selectedPointId = null;
        } else if (this.pointB) {
            this.clearPointB();
        } else if (this.pointA) {
            this.clearPointA();
        } else {
            this.showToast("No point placed to delete.", "info");
        }
    },

    setPointA: function(pointOnTarget) {
        if (!this.targetData || !this.refData) {
            this.showToast("Please load both layers first.", "warning");
            return;
        }

        this.pointA = pointOnTarget;
        this.selectedPointId = 'A';

        document.getElementById('text-point-a').textContent = `Point A: ${this.pointA[1].toFixed(4)}, ${this.pointA[0].toFixed(4)}`;
        document.getElementById('card-point-a')?.classList.add('border-emerald-500');

        this.updatePreviewMarkers();
        this.checkCanAlign();
    },

    setPointB: function(pointOnTarget) {
        if (!this.targetData || !this.refData) return;

        this.pointB = pointOnTarget;
        this.selectedPointId = 'B';

        document.getElementById('text-point-b').textContent = `Point B: ${this.pointB[1].toFixed(4)}, ${this.pointB[0].toFixed(4)}`;
        document.getElementById('card-point-b')?.classList.add('border-rose-500');

        this.updatePreviewMarkers();
        this.checkCanAlign();
    },

    clearPointA: function() {
        this.pointA = null;
        if (this.selectedPointId === 'A') this.selectedPointId = null;
        document.getElementById('text-point-a').textContent = "Point A: Not Set";
        document.getElementById('card-point-a')?.classList.remove('border-emerald-500');
        this.updatePreviewMarkers();
        this.checkCanAlign();
        this.showToast("Point A removed. Click 'Pick A' or '+ Add Point' to set again.", "info");
    },

    clearPointB: function() {
        this.pointB = null;
        if (this.selectedPointId === 'B') this.selectedPointId = null;
        document.getElementById('text-point-b').textContent = "Point B: Not Set";
        document.getElementById('card-point-b')?.classList.remove('border-rose-500');
        this.updatePreviewMarkers();
        this.checkCanAlign();
        this.showToast("Point B removed. Click 'Pick B' or '+ Add Point' to set again.", "info");
    },

    clearPoints: function() {
        this.pointA = null;
        this.pointB = null;
        this.selectedPointId = null;
        this.setTool('none');

        document.getElementById('text-point-a').textContent = "Point A: Not Set";
        document.getElementById('text-point-b').textContent = "Point B: Not Set";
        document.getElementById('card-point-a')?.classList.remove('border-emerald-500');
        document.getElementById('card-point-b')?.classList.remove('border-rose-500');

        this.checkCanAlign();
        this.layerGroups.preview.clearLayers();
        if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();
        this.showToast("Both points removed.", "info");
    },

    checkCanAlign: function() {
        const btnAlign = document.getElementById('btn-apply-align');
        if (!btnAlign) return;
        const canAlign = !!(this.pointA && this.pointB);
        btnAlign.disabled = !canAlign;
        if (canAlign) {
            btnAlign.classList.remove('opacity-50', 'cursor-not-allowed');
        } else {
            btnAlign.classList.add('opacity-50', 'cursor-not-allowed');
        }
    },

    updatePreviewMarkers: function() {
        this.layerGroups.preview.clearLayers();

        // Marker for Point A
        if (this.pointA) {
            const isSel = this.selectedPointId === 'A';
            const iconA = L.divIcon({
                className: 'custom-pin',
                html: `<div style="background:#10b981;color:#fff;font-weight:900;font-size:12px;border:2.5px solid ${isSel ? '#facc15' : '#fff'};border-radius:50%;width:28px;height:28px;display:flex;align-items:center;justify-content:center;box-shadow:${isSel ? '0 0 0 4px #facc15, 0 4px 14px rgba(0,0,0,0.85)' : '0 3px 12px rgba(0,0,0,0.7)'};cursor:pointer;transition:all 0.2s;">A</div>`,
                iconSize: [28, 28],
                iconAnchor: [14, 14]
            });
            const markerA = L.marker([this.pointA[1], this.pointA[0]], { icon: iconA, interactive: true });
            markerA.bindTooltip(`<strong>Point A</strong><br><span style="color:#10b981;font-size:11px;">Click to select &amp; hit Del to delete</span>`);
            markerA.on('click', (e) => {
                L.DomEvent.stopPropagation(e);
                this.selectPoint('A');
            });
            markerA.addTo(this.layerGroups.preview);
        }

        // Marker for Point B
        if (this.pointB) {
            const isSel = this.selectedPointId === 'B';
            const iconB = L.divIcon({
                className: 'custom-pin',
                html: `<div style="background:#ef4444;color:#fff;font-weight:900;font-size:12px;border:2.5px solid ${isSel ? '#facc15' : '#fff'};border-radius:50%;width:28px;height:28px;display:flex;align-items:center;justify-content:center;box-shadow:${isSel ? '0 0 0 4px #facc15, 0 4px 14px rgba(0,0,0,0.85)' : '0 3px 12px rgba(0,0,0,0.7)'};cursor:pointer;transition:all 0.2s;">B</div>`,
                iconSize: [28, 28],
                iconAnchor: [14, 14]
            });
            const markerB = L.marker([this.pointB[1], this.pointB[0]], { icon: iconB, interactive: true });
            markerB.bindTooltip(`<strong>Point B</strong><br><span style="color:#ef4444;font-size:11px;">Click to select &amp; hit Del to delete</span>`);
            markerB.on('click', (e) => {
                L.DomEvent.stopPropagation(e);
                this.selectPoint('B');
            });
            markerB.addTo(this.layerGroups.preview);
        }

        // LIVE CUT PREVIEW: If both A and B are set, highlight the exact segments!
        const targetFC = this.getActiveTargetFC();
        const refFC = this.getActiveRefFC();

        if (this.pointA && this.pointB && targetFC && refFC) {
            try {
                const midAB = [(this.pointA[0] + this.pointB[0]) / 2, (this.pointA[1] + this.pointB[1]) / 2];

                let targetFeat = targetFC.features[0];
                let minT = Infinity;
                (targetFC.features || []).forEach(f => {
                    const r = GeometryAligner.getExteriorRing(f, midAB);
                    if (r && r.ring) {
                        const sA = GeometryAligner.snapToRing(r.ring, this.pointA, 50000);
                        const sB = GeometryAligner.snapToRing(r.ring, this.pointB, 50000);
                        const score = (sA ? sA.distMeters : 50000) + (sB ? sB.distMeters : 50000);
                        if (score < minT) { minT = score; targetFeat = f; }
                    }
                });

                let refFeat = refFC.features[0];
                let minR = Infinity;
                (refFC.features || []).forEach(f => {
                    const r = GeometryAligner.getExteriorRing(f, midAB);
                    if (r && r.ring) {
                        const sA = GeometryAligner.snapToRing(r.ring, this.pointA, 50000);
                        const sB = GeometryAligner.snapToRing(r.ring, this.pointB, 50000);
                        const score = (sA ? sA.distMeters : 50000) + (sB ? sB.distMeters : 50000);
                        if (score < minR) { minR = score; refFeat = f; }
                    }
                });

                const previewData = GeometryAligner.getAlignmentSegments(
                    targetFeat,
                    refFeat,
                    this.pointA,
                    this.pointB
                );

                if (previewData && previewData.replacedSegment && previewData.insertedSegment) {
                    // Replaced Segment on Target (Yellow highlight)
                    const dispReplaced = GeometryAligner.densifyGeodesicPath(previewData.replacedSegment, 2000);
                    L.polyline(dispReplaced.map(p => [p[1], p[0]]), {
                        renderer: this.canvasRenderer,
                        color: '#facc15',
                        weight: 6,
                        opacity: 0.65,
                        dashArray: '8, 8'
                    }).bindTooltip("Target Section Being Replaced (Cut)").addTo(this.layerGroups.preview);

                    // Inserted Segment from Reference (Cyan highlight)
                    const dispInserted = GeometryAligner.densifyGeodesicPath(previewData.insertedSegment, 2000);
                    L.polyline(dispInserted.map(p => [p[1], p[0]]), {
                        renderer: this.canvasRenderer,
                        color: '#38bdf8',
                        weight: 4,
                        opacity: 0.95
                    }).bindTooltip("Reference Boundary Following Exactly (Stitched)").addTo(this.layerGroups.preview);
                }
            } catch (e) {
                console.warn("Cut preview could not be computed:", e);
            }
        }
    },

    // =========================================================================
    // 1-CLICK ACTION: MAKE RED FOLLOW GREEN 100%
    // Creates a new Adjusted Layer if interchanged; keeps it OFF initially
    // =========================================================================
    applyPointToPointAlign: function() {
        if (!this.pointA || !this.pointB) {
            this.showToast("Set both Point A and Point B on map first.", "warning");
            return;
        }

        let sourceFC, refFC, sourceName, refName, isManualMode = false;
        let activeAdjustedLayer = null;

        if (this.manualSnapSession) {
            isManualMode = true;
            sourceFC = this.manualSnapSession.targetLayer.data;
            refFC = this.manualSnapSession.refLayer.data;
            sourceName = this.manualSnapSession.targetLayer.name;
            refName = this.manualSnapSession.refLayer.name;
            if (this.manualSnapSession.targetLayer.type === 'adjusted') {
                activeAdjustedLayer = this.adjustedLayers.find(l => l.id === this.manualSnapSession.targetLayer.id);
            }
        } else {
            if (!this.targetData || !this.refData) return;
            refFC = this.refData;
            refName = this.refName;

            // SEQUENTIAL MULTI-PART EDIT ACCUMULATION:
            // If an adjusted layer exists (e.g. from down sea coast), ALWAYS build on top of it!
            // This guarantees all prior edits are 100% preserved when adding a 2nd, 3rd, 4th edit!
            const visibleAdj = [...this.adjustedLayers].reverse().find(l => l.visible);
            if (visibleAdj) {
                activeAdjustedLayer = visibleAdj;
                sourceFC = visibleAdj.data;
                sourceName = visibleAdj.name;
            } else if (this.adjustedLayers && this.adjustedLayers.length > 0) {
                activeAdjustedLayer = this.adjustedLayers[this.adjustedLayers.length - 1];
                sourceFC = activeAdjustedLayer.data;
                sourceName = activeAdjustedLayer.name;
            } else {
                sourceFC = this.targetData;
                sourceName = this.targetName;
            }
        }

        if (!sourceFC || !refFC) {
            this.showToast("Both layers must be loaded and available.", "warning");
            return;
        }

        if (!sourceFC.features) {
            sourceFC = FileHandler.standardizeGeoJSON(sourceFC, sourceName);
        }
        if (!refFC.features) {
            refFC = FileHandler.standardizeGeoJSON(refFC, refName);
        }

        const midAB = [(this.pointA[0] + this.pointB[0]) / 2, (this.pointA[1] + this.pointB[1]) / 2];

        // Find the feature in sourceFC closest to both pointA and pointB
        let targetIdx = 0;
        let minTargetDist = Infinity;
        sourceFC.features.forEach((feat, idx) => {
            const ringInfo = GeometryAligner.getExteriorRing(feat, midAB);
            if (ringInfo && ringInfo.ring) {
                const snapA = GeometryAligner.snapToRing(ringInfo.ring, this.pointA, 50000);
                const snapB = GeometryAligner.snapToRing(ringInfo.ring, this.pointB, 50000);
                const score = (snapA ? snapA.distMeters : 50000) + (snapB ? snapB.distMeters : 50000);
                if (score < minTargetDist) {
                    minTargetDist = score;
                    targetIdx = idx;
                }
            }
        });

        // Find the feature in refFC closest to both pointA and pointB
        let refIdx = 0;
        let minRefDist = Infinity;
        refFC.features.forEach((feat, idx) => {
            const ringInfo = GeometryAligner.getExteriorRing(feat, midAB);
            if (ringInfo && ringInfo.ring) {
                const snapA = GeometryAligner.snapToRing(ringInfo.ring, this.pointA, 50000);
                const snapB = GeometryAligner.snapToRing(ringInfo.ring, this.pointB, 50000);
                const score = (snapA ? snapA.distMeters : 50000) + (snapB ? snapB.distMeters : 50000);
                if (score < minRefDist) {
                    minRefDist = score;
                    refIdx = idx;
                }
            }
        });

        const targetFeat = sourceFC.features[targetIdx];
        const refFeat = refFC.features[refIdx];

        try {
            const result = GeometryAligner.replaceBoundarySegment(targetFeat, refFeat, this.pointA, this.pointB);

            // If only 1 feature exists, only output the aligned feature
            let updatedFeatures;
            if (sourceFC.features.length <= 1) {
                updatedFeatures = [result.updatedFeature];
            } else {
                updatedFeatures = sourceFC.features.map((f, i) => i === targetIdx ? result.updatedFeature : JSON.parse(JSON.stringify(f)));
            }

            const updatedFC = {
                type: "FeatureCollection",
                name: activeAdjustedLayer ? activeAdjustedLayer.name : `Adjusted_${sourceName}`,
                features: updatedFeatures
            };

            // Save undo snapshot before applying move
            this.pushUndoSnapshot(`Boundary Snap (${sourceName})`);

            let targetLayerObj = null;

            if (activeAdjustedLayer) {
                // ACCUMULATE SEQUENTIAL EDITS: Update active adjusted layer in-place!
                targetLayerObj = activeAdjustedLayer;
                targetLayerObj.data = updatedFC;
                targetLayerObj.visible = true;
            } else {
                // First adjustment: create Adjusted Layer #1
                const defaultPalette = ['#0284c7', '#06b6d4', '#a855f7', '#f59e0b', '#ec4899', '#3b82f6'];
                const layerIndex = this.adjustedLayers.length + 1;
                const chosenColor = defaultPalette[(layerIndex - 1) % defaultPalette.length];

                targetLayerObj = {
                    id: 'adj_' + Date.now(),
                    name: `Adjusted Layer #${layerIndex} (${this.targetName})`,
                    color: chosenColor,
                    visible: true,
                    sourceTargetName: this.targetName,
                    data: updatedFC
                };
                this.adjustedLayers.push(targetLayerObj);
            }

            // Reset interchange flag until next interchange
            this.hasInterchangedSinceLastEdit = false;

            // Render updated adjusted layer without disturbing existing on-screen layer toggles
            this.renderAdjustedLayer(targetLayerObj);
            this.updateStep3UI();
            this.updateUndoButtonsState();
            this.clearPoints();
            this.saveToStorage();

            GeometryAligner.clearCache();
            this.cachedIntersections = null;
            this.computeIntersections();
            this.renderIntersections();

            this.showToast(`✓ Snapped! "${targetLayerObj.name}" updated. All earlier edits remain saved!`, "success");

        } catch (err) {
            console.error("Alignment error:", err);
            this.showToast("Alignment failed: " + err.message, "error");
        }
    },

    // =========================================================================
    // STEP 3: DYNAMIC ON/OFF SWITCH UI (NO TICK BOXES)
    // =========================================================================
    updateStep3UI: function() {
        const container = document.getElementById('step3-layers-container');
        if (!container) return;

        let html = '';

        // 1. Reference Layer Switch (Green)
        html += `
            <div class="flex items-center justify-between p-2 rounded-xl bg-slate-900/90 border border-slate-800">
                <div class="flex items-center gap-2 min-w-0">
                    <span class="w-3 h-3 rounded-full flex-shrink-0" style="background:${this.refColor};"></span>
                    <div class="min-w-0">
                        <span class="font-bold text-slate-200 block text-xs truncate">Reference (Master)</span>
                        <span class="text-[10px] text-slate-400 block truncate">${this.refData ? this.refName : 'Not loaded'}</span>
                    </div>
                </div>
                <div class="flex items-center gap-2 flex-shrink-0">
                    <input type="color" value="${this.refColor}" onchange="App.changeLayerColor('ref', this.value)" class="w-5 h-5 rounded cursor-pointer p-0 bg-transparent border-0" title="Change Color">
                    <button type="button" onclick="App.toggleRefVisibility()" class="toggle-btn ${this.refVisible ? 'is-on' : 'is-off'}" style="${this.refVisible ? 'border-color:' + this.refColor + '; background:' + this.refColor + '20;' : ''}">
                        <span class="toggle-pill" style="${this.refVisible ? 'background:' + this.refColor + ';' : ''}">
                            <span class="toggle-dot" style="${this.refVisible ? 'transform:translateX(14px);' : ''}"></span>
                        </span>
                        <span class="toggle-label" style="${this.refVisible ? 'color:' + this.refColor + ';' : 'color:#94a3b8;'}">${this.refVisible ? 'ON' : 'OFF'}</span>
                    </button>
                </div>
            </div>
        `;

        // 2. Original Target Layer Switch (Red)
        html += `
            <div class="flex items-center justify-between p-2 rounded-xl bg-slate-900/90 border border-slate-800">
                <div class="flex items-center gap-2 min-w-0">
                    <span class="w-3 h-3 rounded-full flex-shrink-0" style="background:${this.targetColor};"></span>
                    <div class="min-w-0">
                        <span class="font-bold text-slate-200 block text-xs truncate">Original Target (Old)</span>
                        <span class="text-[10px] text-slate-400 block truncate">${this.targetData ? this.targetName : 'Not loaded'}</span>
                    </div>
                </div>
                <div class="flex items-center gap-2 flex-shrink-0">
                    <input type="color" value="${this.targetColor}" onchange="App.changeLayerColor('target', this.value)" class="w-5 h-5 rounded cursor-pointer p-0 bg-transparent border-0" title="Change Color">
                    <button type="button" onclick="App.toggleTargetVisibility()" class="toggle-btn ${this.targetVisible ? 'is-on' : 'is-off'}" style="${this.targetVisible ? 'border-color:' + this.targetColor + '; background:' + this.targetColor + '20;' : ''}">
                        <span class="toggle-pill" style="${this.targetVisible ? 'background:' + this.targetColor + ';' : ''}">
                            <span class="toggle-dot" style="${this.targetVisible ? 'transform:translateX(14px);' : ''}"></span>
                        </span>
                        <span class="toggle-label" style="${this.targetVisible ? 'color:' + this.targetColor + ';' : 'color:#94a3b8;'}">${this.targetVisible ? 'ON' : 'OFF'}</span>
                    </button>
                </div>
            </div>
        `;

        // 3. Adjusted Layers (Blue, Cyan, Purple, etc.)
        if (this.adjustedLayers.length === 0) {
            html += `
                <div class="p-2.5 rounded-xl border border-dashed border-slate-800 bg-slate-950/40 text-center text-slate-500 text-[11px]">
                    No adjusted layers created yet.<br>Pick Points A & B above and click Adjust!
                </div>
            `;
        } else {
            this.adjustedLayers.forEach((adj, idx) => {
                const isOn = adj.visible;
                html += `
                    <div class="flex items-center justify-between p-2 rounded-xl bg-slate-900/90 border border-slate-800">
                        <div class="flex items-center gap-2 min-w-0">
                            <span class="w-3 h-3 rounded-full flex-shrink-0" style="background:${adj.color};"></span>
                            <div class="min-w-0">
                                <span class="font-bold text-slate-100 block text-xs truncate">${adj.name}</span>
                                <span class="text-[10px] block truncate" style="color:${adj.color};">100% Coincident</span>
                            </div>
                        </div>
                        <div class="flex items-center gap-1.5 flex-shrink-0">
                            <input type="color" value="${adj.color}" onchange="App.changeAdjustedColor('${adj.id}', this.value)" class="w-5 h-5 rounded cursor-pointer p-0 bg-transparent border-0" title="Change Color">
                            <button type="button" onclick="App.toggleAdjustedVisibility('${adj.id}')" class="toggle-btn ${isOn ? 'is-on' : 'is-off'}" style="${isOn ? 'border-color:' + adj.color + '; background:' + adj.color + '20;' : ''}">
                                <span class="toggle-pill" style="${isOn ? 'background:' + adj.color + ';' : ''}">
                                    <span class="toggle-dot" style="${isOn ? 'transform:translateX(14px);' : ''}"></span>
                                </span>
                                <span class="toggle-label" style="${isOn ? 'color:' + adj.color + ';' : 'color:#94a3b8;'}">${isOn ? 'ON' : 'OFF'}</span>
                            </button>
                            <button type="button" onclick="App.deleteAdjustedLayer('${adj.id}')" class="w-6 h-6 rounded bg-slate-800 hover:bg-rose-950 text-slate-400 hover:text-rose-400 flex items-center justify-center text-[10px] transition" title="Delete this adjusted version">
                                <i class="fa-solid fa-trash-can"></i>
                            </button>
                        </div>
                    </div>
                `;
            });
        }

        container.innerHTML = html;
        this.updateUndoButtonsState();

        const btnAlignLabel = document.getElementById('label-apply-align-text');
        if (btnAlignLabel) {
            const visibleAdj = [...this.adjustedLayers].reverse().find(l => l.visible);
            if (visibleAdj) {
                btnAlignLabel.textContent = `Snap "${visibleAdj.name}" to Guide`;
            } else if (this.adjustedLayers && this.adjustedLayers.length > 0) {
                btnAlignLabel.textContent = `Snap "${this.adjustedLayers[this.adjustedLayers.length - 1].name}" to Guide`;
            } else {
                btnAlignLabel.textContent = `Make Red Follow Green 100%`;
            }
        }
    },

    toggleRefVisibility: function() {
        this.refVisible = !this.refVisible;
        this.renderRefLayer();
        this.cachedIntersections = null;
        this.computeIntersections();
        this.renderIntersections();
        this.updateStep3UI();
        this.saveToStorage();
    },

    toggleTargetVisibility: function() {
        this.targetVisible = !this.targetVisible;
        this.renderTargetLayer();
        this.cachedIntersections = null;
        this.computeIntersections();
        this.renderIntersections();
        this.updateStep3UI();
        this.saveToStorage();
    },

    toggleAdjustedVisibility: function(id) {
        const item = this.adjustedLayers.find(l => l.id === id);
        if (!item) return;

        item.visible = !item.visible;
        this.renderAdjustedLayer(item);
        this.cachedIntersections = null;
        this.computeIntersections();
        this.renderIntersections();
        this.updateStep3UI();
        this.saveToStorage();
    },

    changeLayerColor: function(layerKey, color) {
        if (layerKey === 'ref') {
            this.refColor = color;
            this.renderRefLayer();
        } else if (layerKey === 'target') {
            this.targetColor = color;
            this.renderTargetLayer();
        }
        this.updateStep3UI();
        this.saveToStorage();
    },

    changeAdjustedColor: function(id, color) {
        const item = this.adjustedLayers.find(l => l.id === id);
        if (!item) return;
        item.color = color;
        this.renderAdjustedLayer(item);
        this.updateStep3UI();
        this.saveToStorage();
    },

    deleteAdjustedLayer: function(id) {
        if (!confirm("Delete this adjusted layer?")) return;

        const lg = this.layerGroups.adjustedMap[id];
        if (lg) {
            this.map.removeLayer(lg);
            delete this.layerGroups.adjustedMap[id];
        }

        this.adjustedLayers = this.adjustedLayers.filter(l => l.id !== id);
        this.updateStep3UI();
        this.saveToStorage();
        this.showToast("Adjusted layer deleted.", "info");
    },

    // =========================================================================
    // MANUAL SNAPPING (SELECT 2 LAYERS) & UNDO CONTROLS
    // =========================================================================
    getAvailableLayers: function() {
        const layers = [];
        if (this.refData) {
            layers.push({
                id: 'ref',
                name: `Reference (Master Line): ${this.refName}`,
                data: this.refData,
                color: this.refColor,
                type: 'ref'
            });
        }
        if (this.targetData) {
            layers.push({
                id: 'target',
                name: `Original Target (Old): ${this.targetName}`,
                data: this.targetData,
                color: this.targetColor,
                type: 'target'
            });
        }
        this.adjustedLayers.forEach((adj) => {
            layers.push({
                id: adj.id,
                name: adj.name,
                data: adj.data,
                color: adj.color,
                type: 'adjusted'
            });
        });
        return layers;
    },

    openManualSnapModal: function() {
        const layers = this.getAvailableLayers();
        if (layers.length < 2) {
            this.showToast("Please load both Reference and Target layers before manual snapping.", "warning");
            return;
        }

        const selectRef = document.getElementById('select-manual-ref');
        const selectTarget = document.getElementById('select-manual-target');

        if (selectRef && selectTarget) {
            selectRef.innerHTML = '';
            selectTarget.innerHTML = '';

            layers.forEach((l) => {
                const opt1 = document.createElement('option');
                opt1.value = l.id;
                opt1.textContent = l.name;
                selectRef.appendChild(opt1);

                const opt2 = document.createElement('option');
                opt2.value = l.id;
                opt2.textContent = l.name;
                selectTarget.appendChild(opt2);
            });

            // Set sensible defaults: Guide = 'ref' (first), Target = last adjusted or second
            selectRef.value = layers[0].id;
            selectTarget.value = layers.length > 1 ? layers[layers.length - 1].id : layers[0].id;
            if (selectRef.value === selectTarget.value && layers.length > 1) {
                selectTarget.value = layers[1].id;
            }
        }

        document.getElementById('modal-manual-snap')?.classList.remove('hidden');
    },

    closeManualSnapModal: function() {
        document.getElementById('modal-manual-snap')?.classList.add('hidden');
    },

    confirmManualSnapSession: function() {
        const selectRef = document.getElementById('select-manual-ref');
        const selectTarget = document.getElementById('select-manual-target');

        const refId = selectRef ? selectRef.value : null;
        const targetId = selectTarget ? selectTarget.value : null;

        if (!refId || !targetId) {
            this.showToast("Please select both a Master Guide layer and a Target layer.", "warning");
            return;
        }

        if (refId === targetId) {
            this.showToast("Guide Layer and Layer to Adjust must be two different layers!", "warning");
            return;
        }

        const layers = this.getAvailableLayers();
        const refLayer = layers.find(l => l.id === refId);
        const targetLayer = layers.find(l => l.id === targetId);

        if (!refLayer || !targetLayer) {
            this.showToast("Selected layers could not be found.", "error");
            return;
        }

        // Ensure both selected layers are ON and visible on the map
        if (refLayer.type === 'adjusted') {
            const adj = this.adjustedLayers.find(a => a.id === refLayer.id);
            if (adj && !adj.visible) {
                adj.visible = true;
                this.renderAdjustedLayer(adj);
            }
        } else if (refLayer.type === 'ref' && !this.refVisible) {
            this.refVisible = true;
            this.renderRefLayer();
        } else if (refLayer.type === 'target' && !this.targetVisible) {
            this.targetVisible = true;
            this.renderTargetLayer();
        }

        if (targetLayer.type === 'adjusted') {
            const adj = this.adjustedLayers.find(a => a.id === targetLayer.id);
            if (adj && !adj.visible) {
                adj.visible = true;
                this.renderAdjustedLayer(adj);
            }
        } else if (targetLayer.type === 'ref' && !this.refVisible) {
            this.refVisible = true;
            this.renderRefLayer();
        } else if (targetLayer.type === 'target' && !this.targetVisible) {
            this.targetVisible = true;
            this.renderTargetLayer();
        }
        this.updateStep3UI();

        // Extract coordinates for snapping across all features and parts in both layers
        const originalData = JSON.parse(JSON.stringify(targetLayer.data));
        const targetRings = GeometryAligner.extractAllRingsFromFC(targetLayer.data);
        const guideRings = GeometryAligner.extractAllRingsFromFC(refLayer.data);

        if (targetRings.length === 0) {
            this.showToast("Could not extract boundary coordinates for snapping.", "error");
            return;
        }

        // Clone rings for live editing state
        targetRings.forEach(tr => {
            tr.ring = tr.ring.map(p => [p[0], p[1]]);
            tr.bbox = GeometryAligner.computeBBox(tr.ring);
        });

        guideRings.forEach(gr => {
            if (!gr.bbox) gr.bbox = GeometryAligner.computeBBox(gr.ring);
        });

        this.snappingEditor = {
            refLayer: refLayer,
            targetLayer: targetLayer,
            originalData: originalData,
            targetRings: targetRings,
            guideRings: guideRings,
            selectedVertex: null, // { tIdx, vIdx }
            addVertexMode: false,
            history: [] // Snapping session vertex undo history
        };

        // Clear Point A & Point B to focus on vertex snapping
        this.clearPoints();
        this.activeTool = 'none';
        if (this.layerGroups.intersections) this.layerGroups.intersections.clearLayers();
        if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();

        // Update active manual snap card in Step 2
        const cardActive = document.getElementById('card-manual-snap-active');
        const lblGuide = document.getElementById('label-manual-guide');
        const lblTarget = document.getElementById('label-manual-target');

        if (cardActive) cardActive.classList.remove('hidden');
        if (lblGuide) lblGuide.textContent = refLayer.name;
        if (lblTarget) lblTarget.textContent = targetLayer.name;

        this.closeManualSnapModal();
        this.renderSnappingEditor();

        this.showToast(`✓ Snapping active! Points shown everywhere along boundaries. Drag vertices to snap, or click 'Auto-Snap Gaps' to close sliver gaps.`, "success");
    },

    renderSnappingEditor: function() {
        if (!this.layerGroups.vertexEditor) return;
        this.layerGroups.vertexEditor.clearLayers();
        if (!this.snappingEditor || !this.snappingEditor.targetRings) return;

        const currentZoom = this.map.getZoom();
        const bounds = this.map.getBounds().pad(0.15);
        const minLng = bounds.getWest(), maxLng = bounds.getEast();
        const minLat = bounds.getSouth(), maxLat = bounds.getNorth();
        const center = bounds.getCenter();
        const centerPt = [center.lng, center.lat];

        const guideRings = this.snappingEditor.guideRings || [];
        const targetRings = this.snappingEditor.targetRings || [];

        // 1. Render Cyan working polyline on Canvas for all visible target rings
        targetRings.forEach((tObj, tIdx) => {
            const tb = tObj.bbox;
            if (tb && (tb[2] < minLng || tb[0] > maxLng || tb[3] < minLat || tb[1] > maxLat)) return;
            const ring = tObj.ring;
            if (!ring || ring.length < 2) return;

            const lineCoords = ring.map(p => [p[1], p[0]]);
            const workingPolyline = L.polyline(lineCoords, {
                renderer: this.canvasRenderer,
                color: '#06b6d4',
                weight: 4,
                opacity: 0.95
            });

            // Click directly on the line to insert a vertex right there!
            workingPolyline.on('click', (e) => {
                L.DomEvent.stopPropagation(e);
                this.insertVertexAtClick(e.latlng, tIdx);
            });

            workingPolyline.on('mouseover', () => {
                this.map.getContainer().style.cursor = 'copy';
            });
            workingPolyline.on('mouseout', () => {
                this.map.getContainer().style.cursor = '';
            });

            this.layerGroups.vertexEditor.addLayer(workingPolyline);
        });

        // 2. High-Performance Adaptive Viewport Filtering:
        // When zoomed out (< 13), keep map fast and fluid without DOM handle explosion.
        if (currentZoom < 13) {
            return;
        }

        const candidateVertices = [];
        const candidateMidpoints = [];

        targetRings.forEach((tObj, tIdx) => {
            const tb = tObj.bbox;
            if (tb && (tb[2] < minLng || tb[0] > maxLng || tb[3] < minLat || tb[1] > maxLat)) return;
            const ring = tObj.ring;
            if (!ring || ring.length < 2) return;

            const isClosed = (ring.length > 1 &&
                ring[0][0] === ring[ring.length - 1][0] &&
                ring[0][1] === ring[ring.length - 1][1]);
            const vertexLimit = isClosed ? ring.length - 1 : ring.length;

            // Existing vertices in view
            for (let i = 0; i < vertexLimit; i++) {
                const p = ring[i];
                if (p[0] >= minLng && p[0] <= maxLng && p[1] >= minLat && p[1] <= maxLat) {
                    const isSel = (this.snappingEditor.selectedVertex &&
                        this.snappingEditor.selectedVertex.tIdx === tIdx &&
                        this.snappingEditor.selectedVertex.vIdx === i);
                    const distSq = (p[0] - centerPt[0]) ** 2 + (p[1] - centerPt[1]) ** 2;
                    candidateVertices.push({ tObj, tIdx, vIdx: i, p, isSel, distSq, isClosed });
                }
            }

            // Middle points along each segment in view (1 true midpoint per segment)
            for (let i = 0; i < ring.length - 1; i++) {
                const p0 = ring[i];
                const p1 = ring[i + 1];
                if (Math.max(p0[0], p1[0]) < minLng || Math.min(p0[0], p1[0]) > maxLng ||
                    Math.max(p0[1], p1[1]) < minLat || Math.min(p0[1], p1[1]) > maxLat) {
                    continue;
                }

                const mPt = [(p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2];
                if (mPt[0] >= minLng && mPt[0] <= maxLng && mPt[1] >= minLat && mPt[1] <= maxLat) {
                    const distSq = (mPt[0] - centerPt[0]) ** 2 + (mPt[1] - centerPt[1]) ** 2;
                    candidateMidpoints.push({ tObj, tIdx, segIdx: i, mPt, distSq, isClosed });
                }
            }
        });

        // Safe DOM limits: max 180 vertices and max 100 midpoints in viewport
        if (candidateVertices.length > 180) {
            candidateVertices.sort((a, b) => {
                if (a.isSel) return -1;
                if (b.isSel) return 1;
                return a.distSq - b.distSq;
            });
            candidateVertices.splice(180);
        }

        if (candidateMidpoints.length > 100) {
            candidateMidpoints.sort((a, b) => a.distSq - b.distSq);
            candidateMidpoints.splice(100);
        }

        // 3. Render Midpoint Handles (+)
        candidateMidpoints.forEach(item => {
            const { tObj, tIdx, mPt, isClosed } = item;
            const midIcon = L.divIcon({
                className: 'midpoint-snap-handle',
                html: `<div style="background:#0ea5e9;border:2px dashed #ffffff;border-radius:50%;width:13px;height:13px;display:flex;align-items:center;justify-content:center;box-shadow:0 0 6px rgba(14,165,233,0.9);cursor:pointer;transition:transform 0.15s;" title="Middle Point: Drag to snap to green guide line, or click to insert"><span style="color:#ffffff;font-size:11px;font-weight:900;line-height:1;margin-top:-1px;">+</span></div>`,
                iconSize: [13, 13],
                iconAnchor: [6.5, 6.5]
            });

            const midMarker = L.marker([mPt[1], mPt[0]], { icon: midIcon, draggable: true, zIndexOffset: 1200 });
            let activeInsertedIdx = null;

            midMarker.on('dragstart', () => {
                this.pushSnapHistory();
                const res = GeometryAligner.insertVertexAtSegment(tObj.ring, mPt, 250);
                if (res) {
                    tObj.ring = res.ring;
                    activeInsertedIdx = res.index;
                    this.snappingEditor.selectedVertex = { tIdx, vIdx: activeInsertedIdx };
                    this.snappingEditor.selectedVertexIdx = activeInsertedIdx;
                }
            });

            midMarker.on('drag', (e) => {
                const draggedCoord = [e.latlng.lng, e.latlng.lat];
                const snap = GeometryAligner.snapToGuideLayer(guideRings, draggedCoord, 35);
                if (snap) {
                    midMarker.setLatLng([snap.point[1], snap.point[0]]);
                    this.renderSnapIndicator(snap.point, '#ec4899', `⌖ QGIS Snap: ${snap.type === 'vertex' ? 'Node' : 'Segment'}`, '');
                } else {
                    midMarker.setLatLng(e.latlng);
                    if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();
                }
            });

            midMarker.on('dragend', () => {
                if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();
                const finalLatLng = midMarker.getLatLng();
                const finalCoord = [finalLatLng.lng, finalLatLng.lat];
                if (activeInsertedIdx !== null && tObj.ring[activeInsertedIdx]) {
                    tObj.ring[activeInsertedIdx] = finalCoord;
                    if (isClosed && activeInsertedIdx === 0) {
                        tObj.ring[tObj.ring.length - 1] = finalCoord;
                    }
                }
                tObj.bbox = GeometryAligner.computeBBox(tObj.ring);
                this.renderSnappingEditor();
                this.showToast(`✓ Middle point converted to vertex and snapped!`, "success");
            });

            midMarker.on('click', (e) => {
                L.DomEvent.stopPropagation(e);
                this.pushSnapHistory();
                const res = GeometryAligner.insertVertexAtSegment(tObj.ring, mPt, 250);
                if (res) {
                    tObj.ring = res.ring;
                    tObj.bbox = GeometryAligner.computeBBox(tObj.ring);
                    this.snappingEditor.selectedVertex = { tIdx, vIdx: res.index };
                    this.snappingEditor.selectedVertexIdx = res.index;
                    this.renderSnappingEditor();
                    this.showToast(`✓ Middle point added as vertex! Drag to snap to guide line.`, "info");
                }
            });

            this.layerGroups.vertexEditor.addLayer(midMarker);
        });

        // 4. Render Vertex Handles
        candidateVertices.forEach(item => {
            const { tObj, tIdx, vIdx, p, isSel, isClosed } = item;
            const handleIcon = L.divIcon({
                className: 'vertex-snap-handle',
                html: `<div style="background:${isSel ? '#facc15' : '#0284c7'};border:2px solid ${isSel ? '#ffffff' : '#bae6fd'};border-radius:50%;width:13px;height:13px;box-shadow:${isSel ? '0 0 0 3px #facc15, 0 2px 8px rgba(0,0,0,0.85)' : '0 1px 5px rgba(0,0,0,0.6)'};cursor:pointer;transition:transform 0.15s;" title="Vertex: Drag to snap, or click & hit Del to delete"></div>`,
                iconSize: [13, 13],
                iconAnchor: [6.5, 6.5]
            });

            const marker = L.marker([p[1], p[0]], { icon: handleIcon, draggable: true, zIndexOffset: isSel ? 2000 : 1000 });

            marker.on('dragstart', () => {
                this.pushSnapHistory();
                this.snappingEditor.selectedVertex = { tIdx, vIdx };
            });

            marker.on('drag', (e) => {
                const draggedCoord = [e.latlng.lng, e.latlng.lat];
                const snap = GeometryAligner.snapToGuideLayer(guideRings, draggedCoord, 35);
                if (snap) {
                    marker.setLatLng([snap.point[1], snap.point[0]]);
                    this.renderSnapIndicator(snap.point, '#ec4899', `⌖ QGIS Snap: ${snap.type === 'vertex' ? 'Node' : 'Segment'}`, '');
                } else {
                    if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();
                }
            });

            marker.on('dragend', () => {
                if (this.layerGroups.snap) this.layerGroups.snap.clearLayers();
                const finalLatLng = marker.getLatLng();
                const finalCoord = [finalLatLng.lng, finalLatLng.lat];
                tObj.ring[vIdx] = finalCoord;

                if (isClosed && vIdx === 0) {
                    tObj.ring[tObj.ring.length - 1] = finalCoord;
                }
                tObj.bbox = GeometryAligner.computeBBox(tObj.ring);

                this.renderSnappingEditor();
                this.showToast(`✓ Vertex snapped to reference position.`, "info");
            });

            marker.on('click', (e) => {
                L.DomEvent.stopPropagation(e);
                this.selectVertex(tIdx, vIdx);
            });

            this.layerGroups.vertexEditor.addLayer(marker);
        });
    },

    selectVertex: function(tIdx, vIdx) {
        if (!this.snappingEditor) return;
        this.snappingEditor.selectedVertex = { tIdx, vIdx };
        this.snappingEditor.selectedVertexIdx = vIdx;
        this.renderSnappingEditor();
        this.showToast(`Vertex selected. Hit "Delete" on keyboard or click "Delete Point" to remove.`, "info");
    },

    deleteSelectedVertex: function() {
        if (!this.snappingEditor || !this.snappingEditor.selectedVertex) {
            this.showToast("Click a vertex on the boundary to select it before deleting.", "info");
            return;
        }

        const { tIdx, vIdx } = this.snappingEditor.selectedVertex;
        const tObj = this.snappingEditor.targetRings[tIdx];
        if (!tObj || tObj.ring.length <= 4) {
            this.showToast("Cannot delete: boundary must have at least 3 points.", "warning");
            return;
        }

        this.pushSnapHistory();
        tObj.ring = GeometryAligner.deleteVertexAtIndex(tObj.ring, vIdx);
        tObj.bbox = GeometryAligner.computeBBox(tObj.ring);
        this.snappingEditor.selectedVertex = null;
        this.snappingEditor.selectedVertexIdx = null;

        this.renderSnappingEditor();
        this.showToast(`✓ Vertex deleted from boundary.`, "success");
    },

    toggleAddVertexMode: function() {
        if (!this.snappingEditor) return;
        this.snappingEditor.addVertexMode = !this.snappingEditor.addVertexMode;
        const btn = document.getElementById('btn-snap-add-vertex');
        const lbl = document.getElementById('label-snap-add-vertex');

        if (this.snappingEditor.addVertexMode) {
            btn?.classList.add('ring-2', 'ring-emerald-400', 'bg-emerald-950');
            if (lbl) lbl.textContent = "Click Line to Add";
            this.map.getContainer().style.cursor = 'crosshair';
            this.showToast("Add Point Active: Click anywhere on the boundary line to insert a new point.", "info");
        } else {
            btn?.classList.remove('ring-2', 'ring-emerald-400', 'bg-emerald-950');
            if (lbl) lbl.textContent = "Add Point";
            this.map.getContainer().style.cursor = '';
        }
    },

    insertVertexAtClick: function(latlng, preferredTIdx = null) {
        if (!this.snappingEditor || !this.snappingEditor.targetRings) return;
        const clickPt = [latlng.lng, latlng.lat];

        let targetTIdx = preferredTIdx;
        let insertRes = null;

        if (targetTIdx !== null && this.snappingEditor.targetRings[targetTIdx]) {
            insertRes = GeometryAligner.insertVertexAtSegment(this.snappingEditor.targetRings[targetTIdx].ring, clickPt, 200);
        }

        if (!insertRes) {
            // Find closest ring segment across all target rings (within 200m tolerance)
            let minD = Infinity;
            for (let t = 0; t < this.snappingEditor.targetRings.length; t++) {
                const tr = this.snappingEditor.targetRings[t];
                const res = GeometryAligner.insertVertexAtSegment(tr.ring, clickPt, 200);
                if (res && res.distMeters < minD) {
                    minD = res.distMeters;
                    targetTIdx = t;
                    insertRes = res;
                }
            }
        }

        if (insertRes && targetTIdx !== null) {
            this.pushSnapHistory();
            const tObj = this.snappingEditor.targetRings[targetTIdx];
            tObj.ring = insertRes.ring;
            tObj.bbox = GeometryAligner.computeBBox(tObj.ring);
            this.snappingEditor.selectedVertex = { tIdx: targetTIdx, vIdx: insertRes.index };
            this.snappingEditor.selectedVertexIdx = insertRes.index;
            this.renderSnappingEditor();
            this.showToast(`✓ Point inserted on Target line! Drag to snap to Guide.`, "success");
        } else {
            this.showToast("Click directly on the Blue Target line to insert a new vertex.", "warning");
        }
    },

    autoSnapSliverGaps: function(toleranceMeters = 25) {
        if (!this.snappingEditor) return;
        this.pushSnapHistory();
        const snapped = GeometryAligner.autoSnapAllRings(
            this.snappingEditor.targetRings,
            this.snappingEditor.guideRings,
            toleranceMeters
        );

        if (snapped > 0) {
            this.renderSnappingEditor();
            this.showToast(`✓ Auto-snapped ${snapped} vertices to Guide line (< ${toleranceMeters}m)! Sliver gaps & overlaps closed.`, "success");
        } else {
            this.showToast(`No vertices within ${toleranceMeters}m found. Drag vertices or click near line to add points.`, "info");
        }
    },

    saveManualSnapSession: function() {
        if (!this.snappingEditor) return;

        const targetLayer = this.snappingEditor.targetLayer;
        const updatedFC = JSON.parse(JSON.stringify(targetLayer.data));

        this.snappingEditor.targetRings.forEach(tObj => {
            const feat = updatedFC.features[tObj.featIndex];
            if (!feat || !feat.geometry) return;
            const geom = feat.geometry;
            if (geom.type === 'Polygon') {
                geom.coordinates[0] = tObj.ring;
            } else if (geom.type === 'MultiPolygon') {
                if (geom.coordinates[tObj.partIndex]) {
                    geom.coordinates[tObj.partIndex][0] = tObj.ring;
                }
            } else if (geom.type === 'LineString') {
                geom.coordinates = tObj.ring;
            } else if (geom.type === 'MultiLineString') {
                if (geom.coordinates[tObj.partIndex]) {
                    geom.coordinates[tObj.partIndex] = tObj.ring;
                }
            }
        });

        // Push undo snapshot before applying manual snap changes to layers
        this.pushUndoSnapshot(`Manual Snapping (${targetLayer.name})`);

        if (targetLayer.type === 'adjusted') {
            const adj = this.adjustedLayers.find(a => a.id === targetLayer.id);
            if (adj) {
                adj.data = updatedFC;
                adj.visible = true;
                this.renderAdjustedLayer(adj);
            }
        } else {
            // Target was Original Target: create a new Adjusted Layer
            const layerIndex = this.adjustedLayers.length + 1;
            const defaultPalette = ['#0284c7', '#06b6d4', '#a855f7', '#f59e0b', '#ec4899', '#3b82f6'];
            const chosenColor = defaultPalette[(layerIndex - 1) % defaultPalette.length];
            const newLayer = {
                id: 'adj_' + Date.now(),
                name: `Adjusted Layer #${layerIndex} (${targetLayer.name})`,
                color: chosenColor,
                visible: true,
                sourceTargetName: targetLayer.name,
                data: updatedFC
            };
            this.adjustedLayers.push(newLayer);
            this.renderAdjustedLayer(newLayer);
        }

        // Clear vertex editor layers and exit session
        this.layerGroups.vertexEditor.clearLayers();
        this.snappingEditor = null;
        this.map.getContainer().style.cursor = '';

        document.getElementById('card-manual-snap-active')?.classList.add('hidden');

        this.updateStep3UI();
        this.updateUndoButtonsState();
        this.saveToStorage();
        GeometryAligner.clearCache();
        this.cachedIntersections = null;
        this.computeIntersections();
        this.renderIntersections();

        this.showToast(`✓ Snapping edits saved! All previous edits preserved.`, "success");
    },

    discardManualSnapSession: function() {
        if (!this.snappingEditor) return;
        this.layerGroups.vertexEditor.clearLayers();
        const targetLayer = this.snappingEditor.targetLayer;
        if (targetLayer.type === 'adjusted') {
            const adj = this.adjustedLayers.find(a => a.id === targetLayer.id);
            if (adj) this.renderAdjustedLayer(adj);
        } else {
            this.renderTargetLayer();
        }

        this.snappingEditor = null;
        this.map.getContainer().style.cursor = '';
        document.getElementById('card-manual-snap-active')?.classList.add('hidden');

        GeometryAligner.clearCache();
        this.cachedIntersections = null;
        this.computeIntersections();
        this.renderIntersections();
        this.showToast("Snapping edits discarded.", "info");
    },

    cancelManualSnapSession: function() {
        this.discardManualSnapSession();
    },

    exitManualSnapSession: function() {
        this.discardManualSnapSession();
    },

    pushSnapHistory: function() {
        if (!this.snappingEditor || !this.snappingEditor.targetRings) return;
        if (!this.snappingEditor.undoStack) this.snappingEditor.undoStack = [];
        const snapshot = this.snappingEditor.targetRings.map(tObj => ({
            ring: tObj.ring.map(p => [p[0], p[1]]),
            featIndex: tObj.featIndex,
            partIndex: tObj.partIndex
        }));
        this.snappingEditor.undoStack.push(snapshot);
        if (this.snappingEditor.undoStack.length > 50) this.snappingEditor.undoStack.shift();
        this.updateUndoButtonsState();
    },

    pushUndoSnapshot: function(label = "Alignment Move") {
        if (!this.undoStack) this.undoStack = [];
        this.undoStack.push({
            adjustedLayers: JSON.parse(JSON.stringify(this.adjustedLayers)),
            label: label
        });
        if (this.undoStack.length > 50) this.undoStack.shift();
        this.updateUndoButtonsState();
    },

    undoLastMove: function() {
        // CASE 1: WHILE MANUAL SNAPPING SESSION IS ACTIVE
        // Undo last vertex move or insert inside the active session without touching the layer!
        // NEVER REMOVE THE ADJUSTED LAYER!
        if (this.snappingEditor) {
            const stack = this.snappingEditor.undoStack || this.snappingEditor.history;
            if (stack && stack.length > 0) {
                const prevRings = stack.pop();
                prevRings.forEach((pr, idx) => {
                    if (this.snappingEditor.targetRings[idx]) {
                        this.snappingEditor.targetRings[idx].ring = pr.ring.map(p => [p[0], p[1]]);
                        this.snappingEditor.targetRings[idx].bbox = GeometryAligner.computeBBox(this.snappingEditor.targetRings[idx].ring);
                    }
                });
                this.snappingEditor.selectedVertex = null;
                this.snappingEditor.selectedVertexIdx = null;
                this.renderSnappingEditor();
                this.updateUndoButtonsState();
                this.showToast("✓ Undid last vertex snap move in current session.", "info");
                return;
            } else {
                this.showToast("No more vertex moves to undo in this snapping session.", "info");
                return;
            }
        }

        // CASE 2: NORMAL ALIGNMENT MODE
        if (!this.undoStack || this.undoStack.length === 0) {
            this.showToast("No moves to undo. Layers are in original state.", "info");
            return;
        }

        const snapshot = this.undoStack.pop();
        if (snapshot && snapshot.adjustedLayers) {
            const currentIds = (this.adjustedLayers || []).map(l => l.id);
            const targetIds = snapshot.adjustedLayers.map(l => l.id);
            currentIds.forEach(id => {
                if (!targetIds.includes(id) && this.layerGroups.adjustedMap[id]) {
                    this.map.removeLayer(this.layerGroups.adjustedMap[id]);
                    delete this.layerGroups.adjustedMap[id];
                }
            });

            this.adjustedLayers = JSON.parse(JSON.stringify(snapshot.adjustedLayers));
            this.renderAllAdjustedLayers();
            this.showToast(`✓ Undid: "${snapshot.label}".`, "info");
        }

        this.clearPoints();
        GeometryAligner.clearCache();
        this.cachedIntersections = null;
        this.computeIntersections();
        this.renderIntersections();
        this.updateStep3UI();
        this.updateUndoButtonsState();
        this.saveToStorage();
    },

    undoAllMoves: function() {
        if ((!this.adjustedLayers || this.adjustedLayers.length === 0) && (!this.undoStack || this.undoStack.length === 0)) {
            this.showToast("No moves to undo. Layers are already in original state.", "info");
            return;
        }

        if (!confirm("Undo all moves? This will remove all created adjusted layers and revert back to your original loaded files.")) {
            return;
        }

        // Remove all adjusted layer groups from Leaflet map
        if (this.layerGroups && this.layerGroups.adjustedMap) {
            Object.keys(this.layerGroups.adjustedMap).forEach(id => {
                try {
                    this.map.removeLayer(this.layerGroups.adjustedMap[id]);
                } catch (e) {}
            });
            this.layerGroups.adjustedMap = {};
        }

        this.adjustedLayers = [];
        this.undoStack = [];

        // Exit manual snap mode if active
        if (this.snappingEditor) {
            this.discardManualSnapSession();
        }

        // Restore original Reference and Target layers to visible
        this.refVisible = true;
        this.targetVisible = true;
        this.renderRefLayer();
        this.renderTargetLayer();

        this.clearPoints();
        GeometryAligner.clearCache();
        this.cachedIntersections = null;
        this.computeIntersections();
        this.renderIntersections();

        this.updateStep3UI();
        this.updateUndoButtonsState();
        this.saveToStorage();

        this.showToast("✓ All alignment moves undone! Restored to original loaded layers.", "success");
    },

    updateUndoButtonsState: function() {
        const hasSnappingUndo = Boolean(this.snappingEditor && (
            (this.snappingEditor.undoStack && this.snappingEditor.undoStack.length > 0) ||
            (this.snappingEditor.history && this.snappingEditor.history.length > 0)
        ));
        const hasLayerUndo = Boolean(this.undoStack && this.undoStack.length > 0);
        const canUndoLast = hasSnappingUndo || hasLayerUndo || (this.adjustedLayers && this.adjustedLayers.length > 0);
        const canUndoAll = (this.adjustedLayers && this.adjustedLayers.length > 0) || hasLayerUndo;

        const btnHeaderUndo = document.getElementById('btn-header-undo-all');
        const btnUndoAll = document.getElementById('btn-undo-all');
        const btnUndoLast = document.getElementById('btn-undo-last');

        if (btnHeaderUndo) btnHeaderUndo.disabled = !canUndoAll;
        if (btnUndoAll) btnUndoAll.disabled = !canUndoAll;
        if (btnUndoLast) btnUndoLast.disabled = !canUndoLast;
    },

    // =========================================================================
    // MOBILE / DESKTOP SIDEBAR TOGGLE (GO IN & OUT)
    // =========================================================================
    toggleSidebar: function(forceState) {
        const sidebar = document.getElementById('workflow-sidebar');
        const floatingBtn = document.getElementById('btn-floating-open-sidebar');
        const backdrop = document.getElementById('sidebar-backdrop');
        if (!sidebar) return;

        const isCurrentlyOpen = !sidebar.classList.contains('-translate-x-[120%]') && !sidebar.classList.contains('hidden');
        const shouldOpen = (forceState !== undefined) ? forceState : !isCurrentlyOpen;

        if (shouldOpen) {
            sidebar.classList.remove('-translate-x-[120%]', 'opacity-0', 'pointer-events-none');
            sidebar.classList.add('translate-x-0', 'opacity-100', 'pointer-events-auto');
            if (floatingBtn) floatingBtn.classList.add('hidden');
            if (backdrop && window.innerWidth < 768) backdrop.classList.remove('hidden');
        } else {
            sidebar.classList.add('-translate-x-[120%]', 'opacity-0', 'pointer-events-none');
            sidebar.classList.remove('translate-x-0', 'opacity-100', 'pointer-events-auto');
            if (floatingBtn) floatingBtn.classList.remove('hidden');
            if (backdrop) backdrop.classList.add('hidden');
        }

        setTimeout(() => {
            if (this.map) this.map.invalidateSize();
        }, 320);
    },

    // =========================================================================
    // EXPORT
    // =========================================================================
    openExportModal: function() {
        if (this.adjustedLayers.length === 0 && !this.targetData) {
            this.showToast("No boundary layer available to export.", "warning");
            return;
        }

        const modal = document.getElementById('modal-export');
        const selectLayer = document.getElementById('select-export-layer');

        if (selectLayer) {
            selectLayer.innerHTML = '';
            // Latest adjusted layer first
            [...this.adjustedLayers].reverse().forEach((adj) => {
                const opt = document.createElement('option');
                opt.value = adj.id;
                const count = (adj.data && adj.data.features) ? adj.data.features.length : 0;
                opt.textContent = `★ ${adj.name} (${count} divisions)`;
                selectLayer.appendChild(opt);
            });
            if (this.targetData) {
                const optT = document.createElement('option');
                optT.value = 'target';
                const countT = (this.targetData.features || []).length;
                optT.textContent = `Original Target: ${this.targetName} (${countT} divisions)`;
                selectLayer.appendChild(optT);
            }
        }

        modal?.classList.remove('hidden');
    },

    closeExportModal: function() {
        document.getElementById('modal-export')?.classList.add('hidden');
    },

    executeExport: async function() {
        const selectLayer = document.getElementById('select-export-layer');
        const inputName = document.getElementById('input-export-filename');
        const formatSelect = document.querySelector('input[name="export-format"]:checked');

        const layerId = selectLayer ? selectLayer.value : (this.adjustedLayers[0] && this.adjustedLayers[0].id);
        let layerData = null;
        let layerName = "Adjusted_Division_Boundary";

        if (layerId === 'target' && this.targetData) {
            layerData = this.targetData;
            layerName = this.targetName;
        } else {
            const layerObj = this.adjustedLayers.find(l => l.id === layerId) || this.adjustedLayers[this.adjustedLayers.length - 1];
            if (layerObj) {
                layerData = layerObj.data;
                layerName = layerObj.name;
            }
        }

        if (!layerData) {
            this.showToast("No layer selected to export.", "error");
            return;
        }

        const filename = (inputName && inputName.value.trim()) ? inputName.value.trim() : layerName.replace(/[^a-zA-Z0-9_-]/g, "_");
        const format = formatSelect ? formatSelect.value : "kml";

        this.closeExportModal();
        this.showToast(`Exporting ${format.toUpperCase()} for "${filename}" (${layerData.features ? layerData.features.length : 0} features)...`, "info");

        try {
            await FileHandler.exportDataset(layerData, format, filename);
            this.showToast(`✓ Downloaded: ${filename}.${format === 'shp' ? 'zip' : format}`, "success");
        } catch (err) {
            console.error("Export error:", err);
            this.showToast("Export failed: " + err.message, "error");
        }
    },

    // =========================================================================
    // TOAST NOTIFICATIONS
    // =========================================================================
    showToast: function(msg, type = 'info') {
        const el = document.getElementById('toast');
        const txt = document.getElementById('toast-text');
        if (!el || !txt) return;

        txt.textContent = msg;
        el.className = `fixed bottom-6 right-6 z-50 px-4 py-3 rounded-xl shadow-2xl border text-xs font-bold transition-all duration-300 ${
            type === 'success' ? 'bg-emerald-950 border-emerald-500 text-emerald-300' :
            type === 'warning' ? 'bg-amber-950 border-amber-500 text-amber-300' :
            type === 'error' ? 'bg-rose-950 border-rose-500 text-rose-300' :
            'bg-slate-900 border-slate-700 text-slate-200'
        }`;

        el.classList.remove('opacity-0', 'translate-y-4', 'pointer-events-none');
        clearTimeout(this._tTimer);
        this._tTimer = setTimeout(() => {
            el.classList.add('opacity-0', 'translate-y-4', 'pointer-events-none');
        }, 3500);
    },

    initEventListeners: function() {
        document.getElementById('select-basemap')?.addEventListener('change', (e) => this.setBasemap(e.target.value));

        // Global Keyboard Shortcut: Delete or Backspace key to delete selected vertex or point
        window.addEventListener('keydown', (e) => {
            if (e.key === 'Delete' || e.key === 'Backspace') {
                if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
                // If in Snapping / Vertex Editor mode, delete selected vertex
                if (this.snappingEditor && (this.snappingEditor.selectedVertex || this.snappingEditor.selectedVertexIdx !== null)) {
                    this.deleteSelectedVertex();
                    return;
                }
                this.deleteSelectedPoint();
            }
        });

        // File Uploads
        document.getElementById('input-file-ref')?.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;
            try {
                this.showToast(`Loading Reference file ${file.name}...`, "info");
                const parsed = await FileHandler.parseFile(file);
                this.setReferenceData(parsed.geojson, file.name);
            } catch (err) {
                this.showToast("Error loading file: " + err.message, "error");
            }
        });

        document.getElementById('input-file-target')?.addEventListener('change', async (e) => {
            const file = e.target.files[0];
            if (!file) return;
            try {
                this.showToast(`Loading Target file ${file.name}...`, "info");
                const parsed = await FileHandler.parseFile(file);
                this.setTargetData(parsed.geojson, file.name);
            } catch (err) {
                this.showToast("Error loading file: " + err.message, "error");
            }
        });
    }
};

window.App = App;
window.addEventListener('DOMContentLoaded', () => App.init());

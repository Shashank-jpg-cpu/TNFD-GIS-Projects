/**
 * Geometry Aligner Module - Fast Topological Boundary Conformance Engine
 * Slices target polygon boundary between Point A & Point B and injects exact reference boundary coordinates.
 */

const GeometryAligner = {
    distanceMeters: function(p1, p2) {
        if (!p1 || !p2) return Infinity;
        if (typeof turf !== 'undefined' && turf.distance) {
            return turf.distance(turf.point(p1), turf.point(p2), { units: 'meters' });
        }
        const dx = (p1[0] - p2[0]) * 111320 * Math.cos(((p1[1] + p2[1]) / 2) * Math.PI / 180);
        const dy = (p1[1] - p2[1]) * 111320;
        return Math.sqrt(dx * dx + dy * dy);
    },

    _intersectionCache: new Map(),

    clearCache: function() {
        this._intersectionCache.clear();
    },

    getRingKey: function(ring) {
        if (!ring || ring.length === 0) return "0";
        const len = ring.length;
        const m1 = ring[Math.floor(len * 0.25)];
        const m2 = ring[Math.floor(len * 0.5)];
        const m3 = ring[Math.floor(len * 0.75)];
        return `${len}_${ring[0][0].toFixed(6)}_${ring[0][1].toFixed(6)}_${m1[0].toFixed(6)}_${m2[0].toFixed(6)}_${m3[0].toFixed(6)}_${ring[len - 1][0].toFixed(6)}_${ring[len - 1][1].toFixed(6)}`;
    },

    _EARTH_RADIUS_M: 6371008.8,

    _toVec3: function(pt) {
        const rad = Math.PI / 180;
        const lng = pt[0] * rad;
        const lat = pt[1] * rad;
        const cosLat = Math.cos(lat);
        return [cosLat * Math.cos(lng), cosLat * Math.sin(lng), Math.sin(lat)];
    },

    _fromVec3: function(v) {
        const deg = 180 / Math.PI;
        const hyp = Math.sqrt(v[0] * v[0] + v[1] * v[1]);
        return [Math.atan2(v[1], v[0]) * deg, Math.atan2(v[2], hyp) * deg];
    },

    _cross3: function(a, b) {
        return [
            a[1] * b[2] - a[2] * b[1],
            a[2] * b[0] - a[0] * b[2],
            a[0] * b[1] - a[1] * b[0]
        ];
    },

    _dot3: function(a, b) {
        return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    },

    _norm3: function(v) {
        const len = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
        return len > 0 ? [v[0] / len, v[1] / len, v[2] / len] : null;
    },

    _angle3: function(a, b) {
        const c = this._cross3(a, b);
        const sinA = Math.sqrt(c[0] * c[0] + c[1] * c[1] + c[2] * c[2]);
        return Math.atan2(sinA, this._dot3(a, b));
    },

    _gcProjectOnSegment: function(p0, p1, pt) {
        const v0 = this._toVec3(p0);
        const v1 = this._toVec3(p1);
        const vp = this._toVec3(pt);
        const n = this._norm3(this._cross3(v0, v1));
        if (!n) {
            return { proj: [p0[0], p0[1]], t: 0, distMeters: this.distanceMeters(p0, pt) };
        }
        const d = this._dot3(vp, n);
        const w = this._norm3([vp[0] - d * n[0], vp[1] - d * n[1], vp[2] - d * n[2]]);
        if (!w) {
            return { proj: [p0[0], p0[1]], t: 0, distMeters: this.distanceMeters(p0, pt) };
        }
        const afterStart = this._dot3(this._cross3(v0, w), n) >= -1e-12;
        const beforeEnd = this._dot3(this._cross3(w, v1), n) >= -1e-12;
        if (afterStart && beforeEnd) {
            const totalAng = this._angle3(v0, v1);
            const t = totalAng > 0 ? Math.max(0, Math.min(1, this._angle3(v0, w) / totalAng)) : 0;
            return {
                proj: this._fromVec3(w),
                t: t,
                distMeters: this._angle3(vp, w) * this._EARTH_RADIUS_M
            };
        }
        const d0 = this._angle3(vp, v0);
        const d1 = this._angle3(vp, v1);
        if (d0 <= d1) {
            return { proj: [p0[0], p0[1]], t: 0, distMeters: d0 * this._EARTH_RADIUS_M };
        }
        return { proj: [p1[0], p1[1]], t: 1, distMeters: d1 * this._EARTH_RADIUS_M };
    },

    densifyGeodesicPath: function(coords, maxSegMeters = 2000) {
        if (!coords || coords.length < 2) return coords;
        const out = [];
        for (let i = 0; i < coords.length - 1; i++) {
            const p0 = coords[i], p1 = coords[i + 1];
            out.push([p0[0], p0[1]]);
            const segLen = this.distanceMeters(p0, p1);
            if (segLen > maxSegMeters) {
                const steps = Math.min(256, Math.ceil(segLen / maxSegMeters));
                const v0 = this._toVec3(p0);
                const v1 = this._toVec3(p1);
                const omega = this._angle3(v0, v1);
                const sinOmega = Math.sin(omega);
                if (sinOmega > 1e-10) {
                    for (let k = 1; k < steps; k++) {
                        const f = k / steps;
                        const a = Math.sin((1 - f) * omega) / sinOmega;
                        const b = Math.sin(f * omega) / sinOmega;
                        out.push(this._fromVec3([
                            a * v0[0] + b * v1[0],
                            a * v0[1] + b * v1[1],
                            a * v0[2] + b * v1[2]
                        ]));
                    }
                }
            }
        }
        const last = coords[coords.length - 1];
        out.push([last[0], last[1]]);
        return out;
    },

    densifyGeodesicFC: function(fc, maxSegMeters = 2000) {
        if (!fc) return fc;
        const densifyFeat = (f) => {
            if (!f || !f.geometry) return f;
            const g = f.geometry;
            let newCoords = g.coordinates;
            if (g.type === 'Polygon') {
                newCoords = g.coordinates.map(r => this.densifyGeodesicPath(r, maxSegMeters));
            } else if (g.type === 'MultiPolygon') {
                newCoords = g.coordinates.map(poly => poly.map(r => this.densifyGeodesicPath(r, maxSegMeters)));
            } else if (g.type === 'LineString') {
                newCoords = this.densifyGeodesicPath(g.coordinates, maxSegMeters);
            } else if (g.type === 'MultiLineString') {
                newCoords = g.coordinates.map(r => this.densifyGeodesicPath(r, maxSegMeters));
            }
            return {
                type: "Feature",
                properties: f.properties,
                geometry: { type: g.type, coordinates: newCoords }
            };
        };
        if (fc.type === 'Feature') return densifyFeat(fc);
        if (!fc.features) return fc;
        return {
            type: "FeatureCollection",
            name: fc.name,
            features: fc.features.map(densifyFeat)
        };
    },

    lineSegmentsIntersect: function(p0, p1, p2, p3) {
        const len1 = this.distanceMeters(p0, p1);
        const len2 = this.distanceMeters(p2, p3);
        if (len1 >= 1000 || len2 >= 1000) {
            const v0 = this._toVec3(p0), v1 = this._toVec3(p1);
            const v2 = this._toVec3(p2), v3 = this._toVec3(p3);
            const n1 = this._norm3(this._cross3(v0, v1));
            const n2 = this._norm3(this._cross3(v2, v3));
            if (!n1 || !n2) return null;
            const d = this._norm3(this._cross3(n1, n2));
            if (!d) return null;
            for (const sign of [1, -1]) {
                const u = [d[0] * sign, d[1] * sign, d[2] * sign];
                const on1 = this._dot3(this._cross3(v0, u), n1) >= -1e-11 && this._dot3(this._cross3(u, v1), n1) >= -1e-11;
                const on2 = this._dot3(this._cross3(v2, u), n2) >= -1e-11 && this._dot3(this._cross3(u, v3), n2) >= -1e-11;
                if (on1 && on2) {
                    return this._fromVec3(u);
                }
            }
            return null;
        }
        const s1_x = p1[0] - p0[0], s1_y = p1[1] - p0[1];
        const s2_x = p3[0] - p2[0], s2_y = p3[1] - p2[1];
        const denom = (-s2_x * s1_y + s1_x * s2_y);
        if (Math.abs(denom) < 1e-14) return null;
        const s = (-s1_y * (p0[0] - p2[0]) + s1_x * (p0[1] - p2[1])) / denom;
        const t = ( s2_x * (p0[1] - p2[1]) - s2_y * (p0[0] - p2[0])) / denom;
        if (s >= 0 && s <= 1 && t >= 0 && t <= 1) {
            return [p0[0] + (t * s1_x), p0[1] + (t * s1_y)];
        }
        return null;
    },

    snapToRing: function(ring, clickPt, maxDistMeters = 1000) {
        if (!ring || ring.length < 2) return null;

        const cX = clickPt[0], cY = clickPt[1];
        const cosLat = Math.cos(cY * Math.PI / 180);
        
        // Fast bbox reject in degrees
        const tolDeg = (maxDistMeters / 111320) * 1.5;
        const bMinX = cX - tolDeg, bMaxX = cX + tolDeg;
        const bMinY = cY - tolDeg, bMaxY = cY + tolDeg;

        let bestDistSq = tolDeg * tolDeg;
        let bestProj = null;
        let bestIdx = -1;
        let bestT = 0;

        for (let i = 0; i < ring.length - 1; i++) {
            const p0 = ring[i], p1 = ring[i + 1];
            if (bMaxX < Math.min(p0[0], p1[0]) || bMinX > Math.max(p0[0], p1[0]) ||
                bMaxY < Math.min(p0[1], p1[1]) || bMinY > Math.max(p0[1], p1[1])) {
                continue;
            }

            let px, py, t, dSq;
            if (Math.abs(p1[0] - p0[0]) > 0.01 || Math.abs(p1[1] - p0[1]) > 0.01) {
                const gc = this._gcProjectOnSegment(p0, p1, clickPt);
                px = gc.proj[0];
                py = gc.proj[1];
                t = gc.t;
                const dDeg = gc.distMeters / 111320;
                dSq = dDeg * dDeg;
            } else {
                const rawDx = p1[0] - p0[0];
                const rawDy = p1[1] - p0[1];
                const dx = rawDx * cosLat;
                const lenSq = dx * dx + rawDy * rawDy;
                t = 0;
                if (lenSq > 0) {
                    t = (((cX - p0[0]) * cosLat) * dx + (cY - p0[1]) * rawDy) / lenSq;
                }
                t = t < 0 ? 0 : (t > 1 ? 1 : t);
                px = p0[0] + t * rawDx;
                py = p0[1] + t * rawDy;
                const ddx = (cX - px) * cosLat;
                const ddy = cY - py;
                dSq = ddx * ddx + ddy * ddy;
            }
            if (dSq < bestDistSq) {
                bestDistSq = dSq;
                bestProj = [px, py];
                bestIdx = i;
                bestT = t;
            }
        }

        if (bestIdx === -1) return null;

        const distMeters = Math.sqrt(bestDistSq) * 111320;
        return {
            point: bestProj,
            location: bestIdx + bestT,
            distMeters: distMeters,
            index: bestIdx,
            t: bestT
        };
    },

    snapToGuideLayer: function(guideRings, draggedPt, toleranceMeters = 35, vertexBiasMeters = null) {
        if (!guideRings || guideRings.length === 0 || !draggedPt) return null;
        const cX = draggedPt[0], cY = draggedPt[1];
        const tolDeg = (toleranceMeters / 111320) * 1.5;
        const bMinX = cX - tolDeg, bMaxX = cX + tolDeg;
        const bMinY = cY - tolDeg, bMaxY = cY + tolDeg;
        const cosLat = Math.cos(cY * Math.PI / 180);
        const maxDistSq = ((toleranceMeters / 111320) * (toleranceMeters / 111320));

        let bestVertexSnap = null;
        let bestVertexDistSq = maxDistSq;

        // 1. Check reference vertices (nodes)
        for (let g = 0; g < guideRings.length; g++) {
            const gObj = guideRings[g];
            const ring = gObj.ring || gObj;
            if (!ring || ring.length === 0) continue;
            const bbox = gObj.bbox;
            if (bbox && (bMaxX < bbox[0] || bMinX > bbox[2] || bMaxY < bbox[1] || bMinY > bbox[3])) {
                continue; // completely skip non-overlapping ring
            }

            for (let i = 0; i < ring.length; i++) {
                const rx = ring[i][0], ry = ring[i][1];
                if (rx < bMinX || rx > bMaxX || ry < bMinY || ry > bMaxY) continue;

                const ddx = (cX - rx) * cosLat;
                const ddy = cY - ry;
                const dSq = ddx * ddx + ddy * ddy;
                if (dSq < bestVertexDistSq) {
                    bestVertexDistSq = dSq;
                    const segIdx = Math.min(i, Math.max(0, ring.length - 2));
                    const segT = (i >= ring.length - 1 && ring.length >= 2) ? 1 : 0;
                    bestVertexSnap = {
                        point: [rx, ry],
                        type: 'vertex',
                        distMeters: Math.sqrt(dSq) * 111320,
                        guideIdx: g,
                        ring: ring,
                        index: segIdx,
                        t: segT,
                        location: i
                    };
                }
            }
        }

        // In interactive mode (vertexBiasMeters === null), prioritize vertex snapping directly
        if (bestVertexSnap && vertexBiasMeters === null) return bestVertexSnap;

        // 2. Check segment / edge projection
        let bestEdgeSnap = null;
        let bestEdgeDist = toleranceMeters;
        for (let g = 0; g < guideRings.length; g++) {
            const gObj = guideRings[g];
            const ring = gObj.ring || gObj;
            if (!ring || ring.length < 2) continue;
            const bbox = gObj.bbox;
            if (bbox && (bMaxX < bbox[0] || bMinX > bbox[2] || bMaxY < bbox[1] || bMinY > bbox[3])) {
                continue;
            }
            const snap = this.snapToRing(ring, draggedPt, toleranceMeters);
            if (snap && snap.distMeters <= bestEdgeDist) {
                bestEdgeDist = snap.distMeters;
                bestEdgeSnap = {
                    point: snap.point,
                    type: 'edge',
                    distMeters: snap.distMeters,
                    guideIdx: g,
                    ring: ring,
                    index: snap.index,
                    t: snap.t,
                    location: snap.location
                };
            }
        }

        if (bestVertexSnap && (!bestEdgeSnap || bestVertexSnap.distMeters <= bestEdgeSnap.distMeters + (vertexBiasMeters || 0))) {
            return bestVertexSnap;
        }
        return bestEdgeSnap || bestVertexSnap;
    },

    computeBBox: function(coords) {
        if (!coords || coords.length === 0) return [0, 0, 0, 0];
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (let i = 0; i < coords.length; i++) {
            const x = coords[i][0], y = coords[i][1];
            if (x < minX) minX = x; if (x > maxX) maxX = x;
            if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
        return [minX, minY, maxX, maxY];
    },

    getIntersections: function(ring1, ring2) {
        if (!ring1 || ring1.length < 2 || !ring2 || ring2.length < 2) return [];
        
        const key = this.getRingKey(ring1) + "__" + this.getRingKey(ring2);
        if (this._intersectionCache.has(key)) {
            return this._intersectionCache.get(key);
        }

        // 1. Overall BBox check
        let minX1 = Infinity, maxX1 = -Infinity, minY1 = Infinity, maxY1 = -Infinity;
        for (let i = 0; i < ring1.length; i++) {
            const x = ring1[i][0], y = ring1[i][1];
            if (x < minX1) minX1 = x; if (x > maxX1) maxX1 = x;
            if (y < minY1) minY1 = y; if (y > maxY1) maxY1 = y;
        }

        let minX2 = Infinity, maxX2 = -Infinity, minY2 = Infinity, maxY2 = -Infinity;
        for (let i = 0; i < ring2.length; i++) {
            const x = ring2[i][0], y = ring2[i][1];
            if (x < minX2) minX2 = x; if (x > maxX2) maxX2 = x;
            if (y < minY2) minY2 = y; if (y > maxY2) maxY2 = y;
        }

        const oMinX = Math.max(minX1, minX2), oMaxX = Math.min(maxX1, maxX2);
        const oMinY = Math.max(minY1, minY2), oMaxY = Math.min(maxY1, maxY2);

        if (oMinX > oMaxX || oMinY > oMaxY) {
            this._intersectionCache.set(key, []);
            return [];
        }

        const margin = 0.001;
        const boxMinX = oMinX - margin, boxMaxX = oMaxX + margin;
        const boxMinY = oMinY - margin, boxMaxY = oMaxY + margin;

        const segs1 = [];
        for (let i = 0; i < ring1.length - 1; i++) {
            const p0 = ring1[i], p1 = ring1[i + 1];
            const sMinX = Math.min(p0[0], p1[0]), sMaxX = Math.max(p0[0], p1[0]);
            const sMinY = Math.min(p0[1], p1[1]), sMaxY = Math.max(p0[1], p1[1]);
            if (sMaxX >= boxMinX && sMinX <= boxMaxX && sMaxY >= boxMinY && sMinY <= boxMaxY) {
                segs1.push({ p0, p1, sMinX, sMaxX, sMinY, sMaxY });
            }
        }

        const segs2 = [];
        for (let j = 0; j < ring2.length - 1; j++) {
            const q0 = ring2[j], q1 = ring2[j + 1];
            const sMinX = Math.min(q0[0], q1[0]), sMaxX = Math.max(q0[0], q1[0]);
            const sMinY = Math.min(q0[1], q1[1]), sMaxY = Math.max(q0[1], q1[1]);
            if (sMaxX >= boxMinX && sMinX <= boxMaxX && sMaxY >= boxMinY && sMinY <= boxMaxY) {
                segs2.push({ q0, q1, sMinX, sMaxX, sMinY, sMaxY });
            }
        }

        const intersections = [];
        for (let a = 0; a < segs1.length; a++) {
            const s1 = segs1[a];
            for (let b = 0; b < segs2.length; b++) {
                const s2 = segs2[b];
                if (s1.sMaxX < s2.sMinX || s1.sMinX > s2.sMaxX ||
                    s1.sMaxY < s2.sMinY || s1.sMinY > s2.sMaxY) {
                    continue;
                }
                const inter = this.lineSegmentsIntersect(s1.p0, s1.p1, s2.q0, s2.q1);
                if (inter) {
                    const exists = intersections.some(p => {
                        const dx = (p[0] - inter[0]) * 111320;
                        const dy = (p[1] - inter[1]) * 111320;
                        return (dx * dx + dy * dy) < 1.0;
                    });
                    if (!exists) intersections.push(inter);
                }
            }
        }

        this._intersectionCache.set(key, intersections);
        return intersections;
    },

    snapToRingWithIntersection: function(ring, clickPt, otherRing = null, intersectionToleranceMeters = 40) {
        return this.snapToAnyBoundary(ring, otherRing, clickPt, intersectionToleranceMeters);
    },

    snapToAnyBoundary: function(targetRing, refRing, clickPt, toleranceMeters = 50, cachedIntersections = null) {
        if (!clickPt) return null;

        // 1. Check exact intersections between Target and Reference (if clicked directly within 35m)
        let closestInter = null;
        let minInterDist = Infinity;
        const inters = cachedIntersections || ((targetRing && refRing) ? this.getIntersections(targetRing, refRing) : []);
        if (inters && inters.length > 0) {
            for (let i = 0; i < inters.length; i++) {
                const ipt = inters[i];
                const d = this.distanceMeters(clickPt, ipt);
                if (d <= 35 && d < minInterDist) {
                    minInterDist = d;
                    closestInter = ipt;
                }
            }
        }

        // 2. Check snap to Target boundary (Red) using fast snap
        let snapT = null;
        if (targetRing && targetRing.length >= 2) {
            snapT = this.snapToRing(targetRing, clickPt, toleranceMeters * 2);
        }

        const distT = snapT ? snapT.distMeters : Infinity;

        // If user clicked directly on or very close to an intersection (< 35m), prioritize intersection
        if (closestInter && minInterDist <= distT + 5) {
            return {
                point: closestInter,
                type: 'intersection',
                label: 'Intersection (Shared Point) ✕',
                distMeters: minInterDist,
                color: '#38bdf8',
                isIntersection: true
            };
        }

        // Strict Requirement: User can ONLY snap to Target boundary (Red) or an Intersection.
        // Snapping directly to Reference boundary (Green) alone is strictly blocked!
        if (distT <= toleranceMeters) {
            return {
                point: snapT.point,
                location: snapT.location,
                distMeters: distT,
                index: snapT.index,
                type: 'target',
                label: 'Target Line (Red)',
                color: '#ef4444',
                isIntersection: false
            };
        }

        return null;
    },

    avgDistBetweenPaths: function(pathT, pathR) {
        if (!pathT || pathT.length < 2 || !pathR || pathR.length < 2) return Infinity;
        const samples = [];
        for (let i = 0; i < pathT.length - 1; i++) {
            const a = pathT[i], b = pathT[i + 1];
            samples.push(a);
            samples.push([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]);
        }
        samples.push(pathT[pathT.length - 1]);

        let sum = 0;
        const step = Math.max(1, Math.floor(samples.length / 40));
        let count = 0;
        for (let i = 0; i < samples.length; i += step) {
            const snap = this.snapToRing(pathR, samples[i], 50000000);
            if (snap) {
                sum += snap.distMeters;
                count++;
            }
        }
        return count > 0 ? sum / count : Infinity;
    },

    findNearIntersection: function(pt, intersections, maxDist = 70) {
        if (!pt || !intersections || intersections.length === 0) return null;
        let best = null, minD = Infinity;
        for (let i = 0; i < intersections.length; i++) {
            const d = this.distanceMeters(pt, intersections[i]);
            if (d <= maxDist && d < minD) {
                minD = d;
                best = intersections[i];
            }
        }
        return best;
    },

    getExteriorRing: function(feature, nearPoint = null) {
        if (!feature || !feature.geometry) return null;
        const geom = feature.geometry;

        if (geom.type === 'Polygon') {
            return {
                ring: geom.coordinates[0],
                isMulti: false,
                partIndex: 0
            };
        } else if (geom.type === 'MultiPolygon') {
            if (!nearPoint) {
                let maxLen = 0;
                let bestIdx = 0;
                geom.coordinates.forEach((poly, idx) => {
                    if (poly[0] && poly[0].length > maxLen) {
                        maxLen = poly[0].length;
                        bestIdx = idx;
                    }
                });
                return {
                    ring: geom.coordinates[bestIdx][0],
                    isMulti: true,
                    partIndex: bestIdx
                };
            }

            let bestIdx = 0;
            let minD = Infinity;
            geom.coordinates.forEach((poly, idx) => {
                if (poly[0] && poly[0].length > 2) {
                    const snap = this.snapToRing(poly[0], nearPoint);
                    if (snap && snap.distMeters < minD) {
                        minD = snap.distMeters;
                        bestIdx = idx;
                    }
                }
            });
            return {
                ring: geom.coordinates[bestIdx][0],
                isMulti: true,
                partIndex: bestIdx
            };
        } else if (geom.type === 'LineString') {
            return {
                ring: geom.coordinates,
                isMulti: false,
                partIndex: 0
            };
        } else if (geom.type === 'MultiLineString') {
            if (!nearPoint) {
                let maxLen = 0;
                let bestIdx = 0;
                geom.coordinates.forEach((line, idx) => {
                    if (line && line.length > maxLen) {
                        maxLen = line.length;
                        bestIdx = idx;
                    }
                });
                return {
                    ring: geom.coordinates[bestIdx],
                    isMulti: true,
                    partIndex: bestIdx
                };
            }

            let bestIdx = 0;
            let minD = Infinity;
            geom.coordinates.forEach((line, idx) => {
                if (line && line.length > 1) {
                    const snap = this.snapToRing(line, nearPoint);
                    if (snap && snap.distMeters < minD) {
                        minD = snap.distMeters;
                        bestIdx = idx;
                    }
                }
            });
            return {
                ring: geom.coordinates[bestIdx],
                isMulti: true,
                partIndex: bestIdx
            };
        }
        return null;
    },

    extractRingPath: function(ring, snapA, snapB, preferNearPoint = null) {
        const line = turf.lineString(ring);
        const totalLen = turf.length(line);

        const locA = snapA.location;
        const locB = snapB.location;

        const minLoc = Math.min(locA, locB);
        const maxLoc = Math.max(locA, locB);

        // Path 1: Direct slice between minLoc and maxLoc
        let path1 = [];
        try {
            if (maxLoc - minLoc > 0.00001) {
                path1 = turf.lineSliceAlong(line, minLoc, maxLoc).geometry.coordinates;
            } else {
                path1 = [snapA.point, snapB.point];
            }
        } catch (e) {
            path1 = [snapA.point, snapB.point];
        }

        // Path 2: Wrap-around slice (maxLoc -> end + start -> minLoc)
        let path2 = [];
        try {
            const wrap1 = turf.lineSliceAlong(line, maxLoc, totalLen).geometry.coordinates;
            const wrap2 = turf.lineSliceAlong(line, 0, minLoc).geometry.coordinates;
            path2 = wrap1.concat(wrap2.slice(1));
        } catch (e) {
            path2 = path1;
        }

        const orient = (p) => {
            if (p.length < 2) return p;
            const dStartA = this.distanceMeters(p[0], snapA.point);
            const dEndA = this.distanceMeters(p[p.length - 1], snapA.point);
            if (dEndA < dStartA) return p.slice().reverse();
            return p.slice();
        };

        const oriented1 = orient(path1);
        const oriented2 = orient(path2);

        if (preferNearPoint) {
            const mid1 = oriented1[Math.floor(oriented1.length / 2)];
            const mid2 = oriented2[Math.floor(oriented2.length / 2)];
            const d1 = this.distanceMeters(mid1, preferNearPoint);
            const d2 = this.distanceMeters(mid2, preferNearPoint);
            return d1 <= d2 ? oriented1 : oriented2;
        }

        const len1 = turf.length(turf.lineString(oriented1));
        const len2 = turf.length(turf.lineString(oriented2));
        return len1 <= len2 ? oriented1 : oriented2;
    },

    findSegmentIndexAndParam: function(ring, pt) {
        if (!ring || ring.length < 2) return { index: 0, t: 0, proj: pt, distMeters: 0 };
        const cX = pt[0], cY = pt[1];
        const cosLat = Math.cos(cY * Math.PI / 180);

        let bestIdx = 0;
        let bestDistSq = Infinity;
        let bestT = 0;
        let bestProj = pt;

        for (let i = 0; i < ring.length - 1; i++) {
            const p0 = ring[i];
            const p1 = ring[i + 1];
            let proj, t, dSq;
            if (Math.abs(p1[0] - p0[0]) > 0.01 || Math.abs(p1[1] - p0[1]) > 0.01) {
                const gc = this._gcProjectOnSegment(p0, p1, pt);
                proj = gc.proj;
                t = gc.t;
                const dDeg = gc.distMeters / 111320;
                dSq = dDeg * dDeg;
            } else {
                const rawDx = p1[0] - p0[0];
                const rawDy = p1[1] - p0[1];
                const dx = rawDx * cosLat;
                const segLenSq = dx * dx + rawDy * rawDy;
                t = 0;
                if (segLenSq > 0) {
                    t = (((cX - p0[0]) * cosLat) * dx + (cY - p0[1]) * rawDy) / segLenSq;
                }
                t = t < 0 ? 0 : (t > 1 ? 1 : t);
                proj = [p0[0] + t * rawDx, p0[1] + t * rawDy];

                const ddx = (cX - proj[0]) * cosLat;
                const ddy = cY - proj[1];
                dSq = ddx * ddx + ddy * ddy;
            }
            if (dSq < bestDistSq) {
                bestDistSq = dSq;
                bestIdx = i;
                bestT = t;
                bestProj = proj;
            }
        }

        const distMeters = Math.sqrt(bestDistSq) * 111320;
        return { index: bestIdx, t: bestT, proj: bestProj, distMeters: distMeters };
    },

    sliceRingExact: function(ring, ptA, ptB) {
        const sA = this.findSegmentIndexAndParam(ring, ptA);
        const sB = this.findSegmentIndexAndParam(ring, ptB);

        const paramA = sA.index + sA.t;
        const paramB = sB.index + sB.t;

        const minParam = Math.min(paramA, paramB);
        const maxParam = Math.max(paramA, paramB);
        const aFirst = paramA <= paramB;
        const pStart = aFirst ? sA.proj : sB.proj;
        const pEnd = aFirst ? sB.proj : sA.proj;

        // Path 1: minParam -> maxParam
        const path1 = [pStart];
        const startIdx = Math.floor(minParam);
        const endIdx = Math.floor(maxParam);

        for (let i = startIdx + 1; i <= endIdx; i++) {
            path1.push(ring[i]);
        }
        path1.push(pEnd);

        // Path 2: maxParam -> end, then start -> minParam
        const isClosed = ring.length > 2 && this.distanceMeters(ring[0], ring[ring.length - 1]) < 0.05;
        const endLimit = isClosed ? ring.length - 1 : ring.length;
        const path2 = [pEnd];
        for (let i = endIdx + 1; i < endLimit; i++) {
            path2.push(ring[i]);
        }
        for (let i = 0; i <= startIdx; i++) {
            path2.push(ring[i]);
        }
        path2.push(pStart);

        return {
            path1,
            path2,
            sA,
            sB,
            path1StartTag: aFirst ? 'A' : 'B',
            path1EndTag: aFirst ? 'B' : 'A',
            path2StartTag: aFirst ? 'B' : 'A',
            path2EndTag: aFirst ? 'A' : 'B'
        };
    },

    replaceBoundarySegment: function(targetFeature, refFeature, ptA, ptB) {
        if (!targetFeature || !refFeature || !ptA || !ptB) {
            throw new Error("Target feature, Reference feature, Point A, and Point B are required.");
        }

        const midClick = [(ptA[0] + ptB[0]) / 2, (ptA[1] + ptB[1]) / 2];
        const targetRingInfo = this.getExteriorRing(targetFeature, midClick);
        const refRingInfo = this.getExteriorRing(refFeature, midClick);

        if (!targetRingInfo || !refRingInfo) {
            throw new Error("Could not extract polygon exterior rings for alignment.");
        }

        const targetGeomType = targetFeature.geometry && targetFeature.geometry.type;
        const refGeomType = refFeature.geometry && refFeature.geometry.type;
        const targetIsOpen = (targetGeomType === 'LineString' || targetGeomType === 'MultiLineString');
        const refIsOpen = (refGeomType === 'LineString' || refGeomType === 'MultiLineString');

        let targetRing = targetRingInfo.ring.slice();
        if (!targetIsOpen && targetRing.length > 2 && this.distanceMeters(targetRing[0], targetRing[targetRing.length - 1]) > 0.05) {
            targetRing.push([targetRing[0][0], targetRing[0][1]]);
        }

        let refRing = refRingInfo.ring.slice();
        if (!refIsOpen && refRing.length > 2 && this.distanceMeters(refRing[0], refRing[refRing.length - 1]) > 0.05) {
            refRing.push([refRing[0][0], refRing[0][1]]);
        }

        const intersections = this.getIntersections(targetRing, refRing);

        // Strict User Rule: Never override user points to a random intersection!
        // Only lock if the user clicked directly on or very close to an intersection (< 35m)
        let cleanPtA = ptA.slice();
        let cleanPtB = ptB.slice();

        const interA = this.findNearIntersection(cleanPtA, intersections, 35);
        if (interA) cleanPtA = interA;

        const interB = this.findNearIntersection(cleanPtB, intersections, 35);
        if (interB) cleanPtB = interB;

        // 1. Slice Target & Reference rings using exact topological linear projection
        const tSlices = this.sliceRingExact(targetRing, cleanPtA, cleanPtB);
        const rSlices = this.sliceRingExact(refRing, cleanPtA, cleanPtB);

        if (this.distanceMeters(rSlices.sA.proj, rSlices.sB.proj) < 0.05 &&
            this.distanceMeters(tSlices.sA.proj, tSlices.sB.proj) < 0.05) {
            throw new Error("Point A and Point B must be distinct points along the boundary.");
        }

        const symDist = (a, b) => (this.avgDistBetweenPaths(a, b) + this.avgDistBetweenPaths(b, a)) * 0.5;

        // 2. Choose Reference slice (path1 only for open lines; shortest or tightly matching corridor for closed rings)
        let chosenRefPath, chosenRefStartTag, chosenRefEndTag;
        if (refIsOpen) {
            chosenRefPath = rSlices.path1;
            chosenRefStartTag = rSlices.path1StartTag;
            chosenRefEndTag = rSlices.path1EndTag;
        } else {
            const lenR1 = turf.length(turf.lineString(rSlices.path1));
            const lenR2 = turf.length(turf.lineString(rSlices.path2));
            const r1Shorter = lenR1 <= lenR2;
            const rShort = r1Shorter ? rSlices.path1 : rSlices.path2;
            const rLong = r1Shorter ? rSlices.path2 : rSlices.path1;

            let pickLong = false;
            if (targetIsOpen) {
                const sdShort = symDist(tSlices.path1, rShort);
                const sdLong = symDist(tSlices.path1, rLong);
                if (sdLong < sdShort * 0.35 && sdShort > 100 && sdLong < 500) pickLong = true;
            } else {
                const sdShort = Math.min(symDist(tSlices.path1, rShort), symDist(tSlices.path2, rShort));
                const sdLong = Math.min(symDist(tSlices.path1, rLong), symDist(tSlices.path2, rLong));
                if (sdLong < sdShort * 0.35 && sdShort > 100 && sdLong < 500) pickLong = true;
            }

            const useR1 = pickLong ? !r1Shorter : r1Shorter;
            chosenRefPath = useR1 ? rSlices.path1 : rSlices.path2;
            chosenRefStartTag = useR1 ? rSlices.path1StartTag : rSlices.path2StartTag;
            chosenRefEndTag = useR1 ? rSlices.path1EndTag : rSlices.path2EndTag;
        }

        const snapA_T = { point: tSlices.sA.proj, index: tSlices.sA.index, distMeters: tSlices.sA.distMeters };
        const snapB_T = { point: tSlices.sB.proj, index: tSlices.sB.index, distMeters: tSlices.sB.distMeters };
        const snapA_R = { point: rSlices.sA.proj, index: rSlices.sA.index, distMeters: rSlices.sA.distMeters };
        const snapB_R = { point: rSlices.sB.proj, index: rSlices.sB.index, distMeters: rSlices.sB.distMeters };

        let replacedSegment, alignedRef, newRing;

        if (targetIsOpen) {
            const paramA = tSlices.sA.index + tSlices.sA.t;
            const paramB = tSlices.sB.index + tSlices.sB.t;
            const minParam = Math.min(paramA, paramB);
            const maxParam = Math.max(paramA, paramB);
            const startIdx = Math.floor(minParam);
            const endIdx = Math.floor(maxParam);

            const head = targetRing.slice(0, startIdx + 1).map(p => [p[0], p[1]]);
            head.push([tSlices.path1[0][0], tSlices.path1[0][1]]);
            const tail = [[tSlices.path1[tSlices.path1.length - 1][0], tSlices.path1[tSlices.path1.length - 1][1]]]
                .concat(targetRing.slice(endIdx + 1).map(p => [p[0], p[1]]));

            alignedRef = chosenRefPath.map(p => [p[0], p[1]]);
            if (tSlices.path1StartTag !== chosenRefStartTag) {
                alignedRef.reverse();
            }
            alignedRef = this.cleanDuplicates(alignedRef);

            if (this.distanceMeters(head[head.length - 1], alignedRef[0]) <= 0.5) {
                head[head.length - 1] = [alignedRef[0][0], alignedRef[0][1]];
            }
            if (this.distanceMeters(alignedRef[alignedRef.length - 1], tail[0]) <= 0.5) {
                tail[0] = [alignedRef[alignedRef.length - 1][0], alignedRef[alignedRef.length - 1][1]];
            }

            replacedSegment = tSlices.path1;
            newRing = this.cleanDuplicates(head.concat(alignedRef, tail));
        } else {
            // Determine which Target slice corresponds to the Reference corridor
            const d1 = symDist(tSlices.path1, chosenRefPath);
            const d2 = symDist(tSlices.path2, chosenRefPath);

            let keepSegment, keepStartTag, keepEndTag;
            let pickT1;
            if (Math.abs(d1 - d2) > 2) {
                pickT1 = d1 <= d2;
            } else {
                const lenT1 = turf.length(turf.lineString(tSlices.path1));
                const lenT2 = turf.length(turf.lineString(tSlices.path2));
                pickT1 = lenT1 <= lenT2;
            }

            if (pickT1) {
                replacedSegment = tSlices.path1;
                keepSegment = tSlices.path2;
                keepStartTag = tSlices.path2StartTag;
                keepEndTag = tSlices.path2EndTag;
            } else {
                replacedSegment = tSlices.path2;
                keepSegment = tSlices.path1;
                keepStartTag = tSlices.path1StartTag;
                keepEndTag = tSlices.path1EndTag;
            }

            // 3. Connect keepSegment with chosenRefPath WITHOUT altering chosenRefPath endpoints!
            const keepSeg = keepSegment.map(p => [p[0], p[1]]);
            const keepStart = keepSeg[0];
            const keepEnd = keepSeg[keepSeg.length - 1];

            alignedRef = chosenRefPath.map(p => [p[0], p[1]]);
            if (keepEndTag && chosenRefStartTag && keepEndTag !== keepStartTag && chosenRefStartTag !== chosenRefEndTag) {
                if (keepEndTag !== chosenRefStartTag) {
                    alignedRef.reverse();
                }
            } else {
                const dNormal = this.distanceMeters(keepEnd, alignedRef[0]) + this.distanceMeters(alignedRef[alignedRef.length - 1], keepStart);
                const dReversed = this.distanceMeters(keepEnd, alignedRef[alignedRef.length - 1]) + this.distanceMeters(alignedRef[0], keepStart);
                if (dReversed < dNormal) {
                    alignedRef.reverse();
                }
            }

            // Keep every vertex of alignedRef 100% verbatim on Reference.
            // If Target endpoints already lie within 0.5m of Reference (e.g. intersections),
            // snap Target endpoints to exact Master Reference coordinates so there is zero gap.
            alignedRef = this.cleanDuplicates(alignedRef);
            if (this.distanceMeters(keepEnd, alignedRef[0]) <= 0.5) {
                keepSeg[keepSeg.length - 1] = [alignedRef[0][0], alignedRef[0][1]];
            }
            if (this.distanceMeters(alignedRef[alignedRef.length - 1], keepStart) <= 0.5) {
                keepSeg[0] = [alignedRef[alignedRef.length - 1][0], alignedRef[alignedRef.length - 1][1]];
            }

            // Seamless stitch: Target kept segment connects to verbatim Reference path
            newRing = keepSeg.concat(alignedRef);
            newRing = this.cleanDuplicates(newRing);

            // Ensure closed ring with exact coordinate matching
            const first = newRing[0];
            const last = newRing[newRing.length - 1];
            if (first[0] !== last[0] || first[1] !== last[1]) {
                if (this.distanceMeters(first, last) < 1.0) {
                    newRing[newRing.length - 1] = [first[0], first[1]];
                } else {
                    newRing.push([first[0], first[1]]);
                }
            }
        }

        const updatedFeature = JSON.parse(JSON.stringify(targetFeature));
        if (targetGeomType === 'Polygon') {
            updatedFeature.geometry.coordinates[0] = newRing;
        } else if (targetGeomType === 'MultiPolygon') {
            updatedFeature.geometry.coordinates[targetRingInfo.partIndex][0] = newRing;
        } else if (targetGeomType === 'LineString') {
            updatedFeature.geometry.coordinates = newRing;
        } else if (targetGeomType === 'MultiLineString') {
            updatedFeature.geometry.coordinates[targetRingInfo.partIndex] = newRing;
        } else if (targetRingInfo.isMulti) {
            updatedFeature.geometry.coordinates[targetRingInfo.partIndex][0] = newRing;
        } else {
            updatedFeature.geometry.coordinates[0] = newRing;
        }

        return {
            updatedFeature: updatedFeature,
            replacedSegment: replacedSegment,
            insertedSegment: alignedRef,
            snapA_T: snapA_T,
            snapB_T: snapB_T,
            snapA_R: snapA_R,
            snapB_R: snapB_R,
            verticesReplaced: replacedSegment.length,
            verticesInserted: alignedRef.length
        };
    },

    getAlignmentSegments: function(targetFeature, refFeature, ptA, ptB) {
        try {
            return this.replaceBoundarySegment(targetFeature, refFeature, ptA, ptB);
        } catch (e) {
            return null;
        }
    },

    autoSnapByTolerance: function(targetFeature, refFeature, toleranceMeters = 500) {
        if (!targetFeature || !refFeature) return null;

        const targetRingInfo = this.getExteriorRing(targetFeature);
        const refRingInfo = this.getExteriorRing(refFeature);
        if (!targetRingInfo || !refRingInfo) return null;

        const targetRing = targetRingInfo.ring;
        const refRing = refRingInfo.ring;
        const refLine = turf.lineString(refRing);

        const closeIndices = [];
        for (let i = 0; i < targetRing.length - 1; i++) {
            const pt = targetRing[i];
            const snap = turf.nearestPointOnLine(refLine, turf.point(pt));
            const d = (snap.properties.dist || 0) * 1000;
            if (d <= toleranceMeters) {
                closeIndices.push({ index: i, point: pt, dist: d });
            }
        }

        if (closeIndices.length < 2) return null;

        const groups = [];
        let currentGroup = [closeIndices[0]];

        for (let j = 1; j < closeIndices.length; j++) {
            if (closeIndices[j].index === closeIndices[j - 1].index + 1) {
                currentGroup.push(closeIndices[j]);
            } else {
                if (currentGroup.length >= 2) groups.push(currentGroup);
                currentGroup = [closeIndices[j]];
            }
        }
        if (currentGroup.length >= 2) groups.push(currentGroup);
        if (groups.length === 0) return null;

        groups.sort((a, b) => b.length - a.length);
        const bestGroup = groups[0];

        const ptA = bestGroup[0].point;
        const ptB = bestGroup[bestGroup.length - 1].point;

        return this.replaceBoundarySegment(targetFeature, refFeature, ptA, ptB);
    },

    cleanDuplicates: function(coords) {
        const out = [];
        for (let i = 0; i < coords.length; i++) {
            if (i === 0 || this.distanceMeters(coords[i], coords[i - 1]) > 0.0001) {
                out.push(coords[i]);
            }
        }
        return out;
    },

    insertVertexAtSegment: function(ring, clickPt, maxDistMeters = 80) {
        if (!ring || ring.length < 2 || !clickPt) return null;
        const snap = this.findSegmentIndexAndParam(ring, clickPt);
        if (!snap || snap.index === -1 || (maxDistMeters && snap.distMeters > maxDistMeters)) return null;

        const newRing = ring.slice();
        const insertIdx = snap.index + 1;
        newRing.splice(insertIdx, 0, snap.proj);
        return {
            ring: newRing,
            index: insertIdx,
            point: snap.proj,
            distMeters: snap.distMeters
        };
    },

    deleteVertexAtIndex: function(ring, index) {
        if (!ring || ring.length <= 3) return ring;
        const isClosed = (ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]);
        if (isClosed && ring.length <= 4) return ring;

        const newRing = ring.slice();
        if (isClosed && (index === 0 || index === ring.length - 1)) {
            newRing.shift();
            newRing.pop();
            newRing.push(newRing[0]);
        } else {
            newRing.splice(index, 1);
        }
        return newRing;
    },

    autoSnapGaps: function(targetRing, guideRing, toleranceMeters = 25) {
        if (!targetRing || !guideRing || targetRing.length < 2 || guideRing.length < 2) {
            return { ring: targetRing, snappedCount: 0 };
        }

        const isClosed = (targetRing[0][0] === targetRing[targetRing.length - 1][0] && targetRing[0][1] === targetRing[targetRing.length - 1][1]);
        const newRing = [];
        let snappedCount = 0;

        for (let i = 0; i < targetRing.length; i++) {
            if (isClosed && i === targetRing.length - 1) {
                newRing.push(newRing[0]);
                break;
            }

            const pt = targetRing[i];
            const snap = this.snapToRing(guideRing, pt, toleranceMeters * 2);

            if (snap && snap.distMeters <= toleranceMeters) {
                newRing.push(snap.point);
                snappedCount++;
            } else {
                newRing.push(pt);
            }
        }

        const cleaned = this.cleanDuplicates(newRing);
        if (isClosed && cleaned.length >= 3) {
            if (cleaned[0][0] !== cleaned[cleaned.length - 1][0] || cleaned[0][1] !== cleaned[cleaned.length - 1][1]) {
                cleaned.push(cleaned[0]);
            }
        }

        return {
            ring: cleaned,
            snappedCount: snappedCount
        };
    },

    updateFeatureExteriorRing: function(feature, newRing, partIndex = 0) {
        if (!feature || !feature.geometry) return feature;
        const featCopy = JSON.parse(JSON.stringify(feature));
        const geom = featCopy.geometry;

        if (geom.type === 'Polygon') {
            geom.coordinates[0] = newRing;
        } else if (geom.type === 'MultiPolygon') {
            geom.coordinates[partIndex][0] = newRing;
        } else if (geom.type === 'LineString') {
            geom.coordinates = newRing;
        } else if (geom.type === 'MultiLineString') {
            geom.coordinates[partIndex] = newRing;
        }

        return featCopy;
    },

    extractAllRings: function(feature) {
        if (!feature || !feature.geometry) return [];
        const geom = feature.geometry;
        const rings = [];

        if (geom.type === 'Polygon') {
            if (geom.coordinates && geom.coordinates[0] && geom.coordinates[0].length >= 2) {
                rings.push({
                    ring: geom.coordinates[0],
                    isMulti: false,
                    partIndex: 0,
                    bbox: this.computeBBox(geom.coordinates[0])
                });
            }
        } else if (geom.type === 'MultiPolygon') {
            (geom.coordinates || []).forEach((poly, idx) => {
                if (poly[0] && poly[0].length >= 2) {
                    rings.push({
                        ring: poly[0],
                        isMulti: true,
                        partIndex: idx,
                        bbox: this.computeBBox(poly[0])
                    });
                }
            });
        } else if (geom.type === 'LineString') {
            if (geom.coordinates && geom.coordinates.length >= 2) {
                rings.push({
                    ring: geom.coordinates,
                    isMulti: false,
                    partIndex: 0,
                    bbox: this.computeBBox(geom.coordinates)
                });
            }
        } else if (geom.type === 'MultiLineString') {
            (geom.coordinates || []).forEach((line, idx) => {
                if (line && line.length >= 2) {
                    rings.push({
                        ring: line,
                        isMulti: true,
                        partIndex: idx,
                        bbox: this.computeBBox(line)
                    });
                }
            });
        } else if (geom.type === 'GeometryCollection') {
            (geom.geometries || []).forEach((g, gIdx) => {
                const subRings = this.extractAllRings({ type: 'Feature', geometry: g });
                subRings.forEach(sr => {
                    sr.partIndex = gIdx;
                    rings.push(sr);
                });
            });
        }
        return rings;
    },

    extractAllRingsFromFC: function(fc) {
        if (!fc || !fc.features) return [];
        const allRings = [];
        fc.features.forEach((feat, featIdx) => {
            const rings = this.extractAllRings(feat);
            rings.forEach(r => {
                r.featIndex = featIdx;
                r.feature = feat;
                allRings.push(r);
            });
        });
        return allRings;
    },

    extractGuideIntermediateVertices: function(snap1, snap2, origP1, origP2, toleranceMeters) {
        if (!snap1 || !snap2 || !snap1.ring || snap1.ring !== snap2.ring) return [];
        const gRing = snap1.ring;
        if (gRing.length < 3) return [];

        const isGuideClosed = this.distanceMeters(gRing[0], gRing[gRing.length - 1]) < 0.05;
        const N = isGuideClosed ? gRing.length - 1 : gRing.length;
        if (N < 2) return [];

        const l1 = isGuideClosed ? ((snap1.location % N) + N) % N : snap1.location;
        const l2 = isGuideClosed ? ((snap2.location % N) + N) % N : snap2.location;

        const pathLen = (pts) => {
            let sum = 0;
            for (let i = 0; i < pts.length - 1; i++) sum += this.distanceMeters(pts[i], pts[i + 1]);
            return sum;
        };

        const buildDir = (dir) => {
            const verts = [];
            if (dir > 0) {
                if (!isGuideClosed && l2 < l1) return null;
                const delta = isGuideClosed ? ((l2 - l1 + N) % N) : (l2 - l1);
                const kStart = Math.floor(l1) + 1;
                const kEnd = Math.floor(l1 + delta);
                for (let k = kStart; k <= kEnd; k++) {
                    const pt = gRing[k % N];
                    verts.push([pt[0], pt[1]]);
                }
            } else {
                if (!isGuideClosed && l2 > l1) return null;
                const delta = isGuideClosed ? ((l1 - l2 + N) % N) : (l1 - l2);
                const kStart = Math.ceil(l1) - 1;
                const kEnd = Math.ceil(l1 - delta);
                for (let k = kStart; k >= kEnd; k--) {
                    const pt = gRing[((k % N) + N) % N];
                    verts.push([pt[0], pt[1]]);
                }
            }
            return verts;
        };

        const fwd = buildDir(1);
        const bwd = buildDir(-1);
        let best = null;
        if (fwd && bwd) {
            const lenF = pathLen([snap1.point, ...fwd, snap2.point]);
            const lenB = pathLen([snap1.point, ...bwd, snap2.point]);
            best = lenF <= lenB ? fwd : bwd;
        } else {
            best = fwd || bwd || [];
        }

        if (!best || best.length === 0) return [];

        // Verify vertices track the Target corridor rather than looping around a far side
        const maxVertOffset = toleranceMeters * 2.5 + 10;
        for (let i = 0; i < best.length; i++) {
            const s = this.snapToRing([origP1, origP2], best[i], maxVertOffset * 2);
            if (!s || s.distMeters > maxVertOffset) {
                return [];
            }
        }
        return best;
    },

    autoSnapAllRings: function(targetRings, guideRings, toleranceMeters = 25) {
        if (!targetRings || !guideRings || targetRings.length === 0 || guideRings.length === 0) return 0;
        let totalSnapped = 0;
        const tolDeg = (toleranceMeters / 111320) + 0.0005;

        targetRings.forEach(tObj => {
            if (!tObj.ring || tObj.ring.length < 2) return;
            const tb = tObj.bbox || this.computeBBox(tObj.ring);

            // Find guide rings that physically overlap this target ring's bbox
            const candidateGuides = guideRings.filter(gObj => {
                if (!gObj.ring || gObj.ring.length < 2) return false;
                const gb = gObj.bbox || this.computeBBox(gObj.ring);
                return !(tb[2] < gb[0] - tolDeg || tb[0] > gb[2] + tolDeg ||
                         tb[3] < gb[1] - tolDeg || tb[1] > gb[3] + tolDeg);
            });

            if (candidateGuides.length === 0) return;

            const isClosed = (tObj.ring[0][0] === tObj.ring[tObj.ring.length - 1][0] &&
                              tObj.ring[0][1] === tObj.ring[tObj.ring.length - 1][1]);
            const len = isClosed ? tObj.ring.length - 1 : tObj.ring.length;
            const snaps = [];

            for (let i = 0; i < len; i++) {
                const pt = tObj.ring[i];
                const snap = this.snapToGuideLayer(candidateGuides, pt, toleranceMeters, 2.0);
                if (snap) totalSnapped++;
                snaps.push(snap);
            }

            let newRing = [];
            for (let i = 0; i < len; i++) {
                const currPt = snaps[i] ? snaps[i].point : tObj.ring[i];
                newRing.push([currPt[0], currPt[1]]);

                const nextIdx = (i + 1) < len ? (i + 1) : (isClosed ? 0 : -1);
                if (nextIdx !== -1 && snaps[i] && snaps[nextIdx]) {
                    const mids = this.extractGuideIntermediateVertices(
                        snaps[i], snaps[nextIdx], tObj.ring[i], tObj.ring[nextIdx], toleranceMeters
                    );
                    for (let m = 0; m < mids.length; m++) {
                        newRing.push(mids[m]);
                    }
                }
            }

            newRing = this.cleanDuplicates(newRing);
            if (isClosed && newRing.length >= 2) {
                if (newRing[0][0] !== newRing[newRing.length - 1][0] ||
                    newRing[0][1] !== newRing[newRing.length - 1][1]) {
                    newRing.push([newRing[0][0], newRing[0][1]]);
                }
            }
            tObj.ring = newRing;
            tObj.bbox = this.computeBBox(newRing);
        });

        return totalSnapped;
    }
};

if (typeof window !== "undefined") {
    window.GeometryAligner = GeometryAligner;
}
if (typeof module !== "undefined") {
    module.exports = GeometryAligner;
}
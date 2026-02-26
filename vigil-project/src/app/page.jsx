"use client";
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Stars, useTexture } from "@react-three/drei";
import { useRef, useState, useEffect, Suspense, useCallback, forwardRef } from "react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import Header from "@/components/Header";
import Footer from "@/components/Footer";
import * as satellite from "satellite.js";
import { Line } from "@react-three/drei";
import { toast } from "sonner";

const EARTH_RADIUS_KM = 6371;
const SCALE = 1 / 3185;
const SATELLITE_SIZE = 0.008;
const SATELLITE_HOVER_SCALE = 2.5;

function getSatelliteCartesian(lat, lon, alt) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lon + 180) * (Math.PI / 180);
  const radius = EARTH_RADIUS_KM + alt;
  const x = radius * Math.sin(phi) * Math.cos(theta);
  const y = radius * Math.cos(phi);
  const z = radius * Math.sin(phi) * Math.sin(theta);
  return { x, y, z };
}


/* -------------------- PASS PREDICTION LOGIC -------------------- */
function predictNextPass(line1, line2, observerLat, observerLon, observerAlt = 0) {
  if (!line1 || !line2) return null;
  const satrec = satellite.twoline2satrec(line1, line2);
  const observerGd = {
    latitude: satellite.degreesToRadians(observerLat),
    longitude: satellite.degreesToRadians(observerLon),
    height: observerAlt / 1000
  };

  const now = new Date();
  const stepMinutes = 1;
  const searchLimitMinutes = 24 * 60; // search for 24 hours

  let nextPass = null;

  for (let i = 0; i < searchLimitMinutes; i += stepMinutes) {
    const time = new Date(now.getTime() + i * 60 * 1000);
    const gmst = satellite.gstime(time);
    const pv = satellite.propagate(satrec, time);

    if (pv.position) {
      const positionEcf = satellite.eciToEcf(pv.position, gmst);
      const lookAngles = satellite.ecfToLookAngles(observerGd, positionEcf);
      const elevation = satellite.radiansToDegrees(lookAngles.elevation);

      if (elevation > 0) {
        // We found the start of a pass. Now find the peak (culmination).
        let maxElevation = elevation;
        let peakTime = time;

        // Search forward in 10-second steps to find the highest point
        for (let j = 1; j <= 120; j++) { // Search up to 20 minutes ahead
          const fineTime = new Date(time.getTime() + j * 10 * 1000);
          const fineGmst = satellite.gstime(fineTime);
          const finePv = satellite.propagate(satrec, fineTime);

          if (finePv.position) {
            const fineEcf = satellite.eciToEcf(finePv.position, fineGmst);
            const fineLook = satellite.ecfToLookAngles(observerGd, fineEcf);
            const fineElev = satellite.radiansToDegrees(fineLook.elevation);

            if (fineElev > maxElevation) {
              maxElevation = fineElev;
              peakTime = fineTime;
            } else if (fineElev < 0 || fineElev < maxElevation - 2) {
              // Elevation is dropping significantly, we've passed the peak
              break;
            }
          } else {
            break;
          }
        }

        nextPass = {
          time: peakTime,
          elevation: maxElevation
        };
        break;
      }
    }
  }

  return nextPass;
}

/* -------------------- CACHE LOGIC -------------------- */
const SATELLITE_CACHE = new Map();
const CACHE_TTL = 2 * 60 * 1000; // 2 minutes

async function fetchWithCache(url) {
  const cached = SATELLITE_CACHE.get(url);
  const now = Date.now();
  if (cached && now - cached.timestamp < CACHE_TTL) {
    return cached.data;
  }
  const res = await fetch(url);
  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || `HTTP error! status: ${res.status}`);
  }
  const data = await res.json();
  SATELLITE_CACHE.set(url, { data, timestamp: now });
  return data;
}/* -------------------- COLOR PALETTE -------------------- */
const SATELLITE_COLORS = {
  ISS: "#ff4d4d",        // Vibrant Red
  Starlink: "#00ffcc",   // Cyan/Teal
  Beidou: "#fd07b3",     // Pink/Magenta
  GlobalStar: "#3366ff", // Bright Blue
  Glonass: "#15ff00",    // Neon Green
  GPS: "#ffffff",        // Pure White
  Iridium: "#ffd900",    // Golden Yellow
  OneWeb: "#ff9500",     // Vibrant Orange
  TLE: "#00ddeb"         // Azure Cyan
};

/* -------------------- EARTH COMPONENT -------------------- */
const Earth = forwardRef(({ children, isFollowing, onLoaded }, ref) => {
  const texture = useTexture("/earth.jpg");
  const localEarthRef = useRef();

  // Expose the mesh ref to the parent if provided
  useEffect(() => {
    if (ref && typeof ref !== 'function') {
      ref.current = localEarthRef.current;
    }
  }, [ref]);

  useEffect(() => {
    if (texture) {
      onLoaded?.();
    }
  }, [texture, onLoaded]);

  const velocity = useRef({ x: 0, y: 0 });
  const friction = 0.95;

  const { gl } = useThree();
  const isDragging = useRef(false);
  const prev = useRef({ x: 0, y: 0 });
  const sensitivity = 0.0025;


  useEffect(() => {
    const handleDown = (e) => {
      isDragging.current = true;
      prev.current = { x: e.clientX, y: e.clientY };
    };
    const handleUp = () => {
      isDragging.current = false;
    };
    const handleMove = (e) => {
      if (!isDragging.current) return;
      const dx = e.clientX - prev.current.x;
      const dy = e.clientY - prev.current.y;
      prev.current = { x: e.clientX, y: e.clientY };

      velocity.current.x = dx * sensitivity;
      velocity.current.y = dy * sensitivity;
    };

    const canvas = gl.domElement;
    canvas.addEventListener('pointerdown', handleDown);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointermove', handleMove);

    return () => {
      canvas.removeEventListener('pointerdown', handleDown);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointermove', handleMove);
    };
  }, [gl]);

  useFrame(() => {
    if (localEarthRef.current && !isFollowing) {
      localEarthRef.current.rotation.y += velocity.current.x;
      localEarthRef.current.rotation.x += velocity.current.y;
      velocity.current.x *= friction;
      velocity.current.y *= friction;

      localEarthRef.current.rotation.x = Math.max(
        -Math.PI / 2,
        Math.min(Math.PI / 2, localEarthRef.current.rotation.x)
      );
    }
  });


  return (
    <mesh ref={localEarthRef}>
      <sphereGeometry args={[2, 64, 64]} />
      <meshStandardMaterial map={texture} roughness={1} metalness={0} />
      {children}
    </mesh>
  );
});

/* -------------------- ISS HANDLER -------------------- */
function ISSMarker({ visible, setSelectedSatellite, onLoaded }) {
  const markerRef = useRef();
  const [data, setData] = useState(null);
  const hasLoadedOnce = useRef(false);

  useEffect(() => {
    async function fetchISS() {
      try {
        const res = await fetchWithCache("/api/iss");
        setData(res);
        const { x, y, z } = res.cartesian;

        if (markerRef.current) {
          markerRef.current.position.set(x * SCALE, y * SCALE, z * SCALE);
        }
      } catch (err) {
        console.error("ISS fetch error:", err);
        toast.error("Failed to load ISS data", { description: err.message });
      } finally {
        if (!hasLoadedOnce.current) {
          onLoaded?.();
          hasLoadedOnce.current = true;
        }
      }
    }

    fetchISS();
  }, [onLoaded]);

  return (
    <group visible={visible}>
      <mesh
        ref={markerRef}
        onClick={(e) => {
          e.stopPropagation();
          if (data) {
            setSelectedSatellite({
              name: "ISS",
              line1: data.tle1,
              line2: data.tle2,
              intldes_year: "1998", // ISS launch year
              ...data
            });
          }
        }}
      >
        <sphereGeometry args={[0.01, 16, 16]} />
        <meshBasicMaterial color={SATELLITE_COLORS.ISS} />
      </mesh>
    </group>
  );
}


function StarlinkMarkers({ visible, setSelectedSatellite, onLoaded }) {
  const meshRef = useRef();
  const [temp] = useState(() => new THREE.Object3D());
  const [raw, setRaw] = useState([]);
  const hoveredIdx = useRef(null);
  const hasLoadedOnce = useRef(false);

  useEffect(() => {
    async function fetchStarlink() {
      try {
        const data = await fetchWithCache("/api/starlink");
        setRaw(data);
      } catch (err) {
        console.error("Starlink fetch error:", err);
        toast.error("Failed to load Starlink data", { description: err.message });
      } finally {
        if (!hasLoadedOnce.current) {
          onLoaded?.();
          hasLoadedOnce.current = true;
        }
      }
    }
    fetchStarlink();
  }, [onLoaded]);

  useEffect(() => {
    if (meshRef.current && raw.length > 0) {
      temp.rotation.set(0, 0, 0);
      raw.forEach((s, i) => {
        temp.scale.set(1, 1, 1);
        temp.position.set(s.cartesian.x * SCALE, s.cartesian.y * SCALE, s.cartesian.z * SCALE);
        temp.updateMatrix();
        meshRef.current.setMatrixAt(i, temp.matrix);
      });
      meshRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [raw]);

  const onPointerOver = useCallback((e) => {
    e.stopPropagation();
    if (!meshRef.current || raw.length === 0) return;
    const id = e.instanceId;
    if (hoveredIdx.current === id) return;

    if (hoveredIdx.current !== null && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
    }

    const newSat = raw[id];
    if (newSat) {
      temp.scale.set(SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE);
      temp.position.set(newSat.cartesian.x * SCALE, newSat.cartesian.y * SCALE, newSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(id, temp.matrix);
    }

    meshRef.current.instanceMatrix.needsUpdate = true;
    hoveredIdx.current = id;
    document.body.style.cursor = 'pointer';
  }, [raw, temp]);

  const onPointerOut = useCallback((e) => {
    if (hoveredIdx.current !== null && meshRef.current && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
      meshRef.current.instanceMatrix.needsUpdate = true;
      hoveredIdx.current = null;
    }
    document.body.style.cursor = 'auto';
  }, [raw, temp]);

  return (
    <instancedMesh
      key={`starlink-${raw.length}`}
      ref={meshRef}
      args={[null, null, raw.length]}
      visible={visible}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onClick={async (e) => {
        e.stopPropagation();
        const instanceId = e.instanceId;
        const sat = raw[instanceId];
        const info = await fetchWithCache(`/api/satinfo?satnum=${sat.satnum}`);
        setSelectedSatellite({
          ...info,
          latitude: sat.latitude,
          longitude: sat.longitude,
          altitude: sat.altitude
        });
      }}
    >
      <sphereGeometry args={[SATELLITE_SIZE, 8, 8]} />
      <meshBasicMaterial color={SATELLITE_COLORS.Starlink} />
    </instancedMesh>
  );
}
/* -------------------- Beidou HANDLER -------------------- */
function BeidouMarkers({ visible, setSelectedSatellite, onLoaded }) {
  const meshRef = useRef();
  const [temp] = useState(() => new THREE.Object3D());
  const [raw, setRaw] = useState([]);
  const hoveredIdx = useRef(null);
  const hasLoadedOnce = useRef(false);

  useEffect(() => {
    async function fetchBeidou() {
      try {
        const data = await fetchWithCache("/api/beidou");
        setRaw(data);
      } catch (err) {
        console.error("Beidou fetch error:", err);
        toast.error("Failed to load Beidou data", { description: err.message });
      } finally {
        if (!hasLoadedOnce.current) {
          onLoaded?.();
          hasLoadedOnce.current = true;
        }
      }
    }
    fetchBeidou();
  }, [onLoaded]);

  useEffect(() => {
    if (meshRef.current && raw.length > 0) {
      temp.rotation.set(0, 0, 0);
      raw.forEach((s, i) => {
        temp.scale.set(1, 1, 1);
        temp.position.set(s.cartesian.x * SCALE, s.cartesian.y * SCALE, s.cartesian.z * SCALE);
        temp.updateMatrix();
        meshRef.current.setMatrixAt(i, temp.matrix);
      });
      meshRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [raw]);

  const onPointerOver = useCallback((e) => {
    e.stopPropagation();
    if (!meshRef.current || raw.length === 0) return;
    const id = e.instanceId;
    if (hoveredIdx.current === id) return;

    if (hoveredIdx.current !== null && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
    }
    const newSat = raw[id];
    if (newSat) {
      temp.scale.set(SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE);
      temp.position.set(newSat.cartesian.x * SCALE, newSat.cartesian.y * SCALE, newSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(id, temp.matrix);
    }
    meshRef.current.instanceMatrix.needsUpdate = true;
    hoveredIdx.current = id;
    document.body.style.cursor = 'pointer';
  }, [raw, temp]);

  const onPointerOut = useCallback((e) => {
    if (hoveredIdx.current !== null && meshRef.current && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
      meshRef.current.instanceMatrix.needsUpdate = true;
      hoveredIdx.current = null;
    }
    document.body.style.cursor = 'auto';
  }, [raw, temp]);

  return (
    <instancedMesh key={`beidou-${raw.length}`} ref={meshRef} args={[null, null, raw.length]} visible={visible}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onClick={async (e) => {
        e.stopPropagation();
        const sat = raw[e.instanceId];
        const info = await fetchWithCache(`/api/satinfo?satnum=${sat.satnum}`);
        setSelectedSatellite({ ...info, latitude: sat.latitude, longitude: sat.longitude, altitude: sat.altitude });
      }}
    >
      <sphereGeometry args={[SATELLITE_SIZE, 8, 8]} />
      <meshBasicMaterial color={SATELLITE_COLORS.Beidou} />
    </instancedMesh>
  );
}

/* -------------------- GlobalStar HANDLER -------------------- */
function GlobalStarMarkers({ visible, setSelectedSatellite, onLoaded }) {
  const meshRef = useRef();
  const [temp] = useState(() => new THREE.Object3D());
  const [raw, setRaw] = useState([]);
  const hoveredIdx = useRef(null);
  const hasLoadedOnce = useRef(false);

  useEffect(() => {
    async function fetchGlobalStar() {
      try {
        const data = await fetchWithCache("/api/globalstar");
        setRaw(data);
      } catch (err) {
        console.error("GlobalStar fetch error:", err);
        toast.error("Failed to load GlobalStar data", { description: err.message });
      } finally {
        if (!hasLoadedOnce.current) {
          onLoaded?.();
          hasLoadedOnce.current = true;
        }
      }
    }
    fetchGlobalStar();
  }, [onLoaded]);

  useEffect(() => {
    if (meshRef.current && raw.length > 0) {
      temp.rotation.set(0, 0, 0);
      raw.forEach((s, i) => {
        temp.scale.set(1, 1, 1);
        temp.position.set(s.cartesian.x * SCALE, s.cartesian.y * SCALE, s.cartesian.z * SCALE);
        temp.updateMatrix();
        meshRef.current.setMatrixAt(i, temp.matrix);
      });
      meshRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [raw]);

  const onPointerOver = useCallback((e) => {
    e.stopPropagation();
    if (!meshRef.current || raw.length === 0) return;
    const id = e.instanceId;
    if (hoveredIdx.current === id) return;

    if (hoveredIdx.current !== null && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
    }
    const newSat = raw[id];
    if (newSat) {
      temp.scale.set(SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE);
      temp.position.set(newSat.cartesian.x * SCALE, newSat.cartesian.y * SCALE, newSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(id, temp.matrix);
    }
    meshRef.current.instanceMatrix.needsUpdate = true;
    hoveredIdx.current = id;
    document.body.style.cursor = 'pointer';
  }, [raw, temp]);

  const onPointerOut = useCallback((e) => {
    if (hoveredIdx.current !== null && meshRef.current && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
      meshRef.current.instanceMatrix.needsUpdate = true;
      hoveredIdx.current = null;
    }
    document.body.style.cursor = 'auto';
  }, [raw, temp]);

  return (
    <instancedMesh key={`globalstar-${raw.length}`} ref={meshRef} args={[null, null, raw.length]} visible={visible}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onClick={async (e) => {
        e.stopPropagation();
        const sat = raw[e.instanceId];
        const info = await fetchWithCache(`/api/satinfo?satnum=${sat.satnum}`);
        setSelectedSatellite({ ...info, latitude: sat.latitude, longitude: sat.longitude, altitude: sat.altitude });
      }}
    >
      <sphereGeometry args={[SATELLITE_SIZE, 8, 8]} />
      <meshBasicMaterial color={SATELLITE_COLORS.GlobalStar} />
    </instancedMesh>
  );
}

/* -------------------- Glonass HANDLER -------------------- */
function GlonassMarkers({ visible, setSelectedSatellite, onLoaded }) {
  const meshRef = useRef();
  const [temp] = useState(() => new THREE.Object3D());
  const [raw, setRaw] = useState([]);
  const hoveredIdx = useRef(null);
  const hasLoadedOnce = useRef(false);

  useEffect(() => {
    async function fetchGlonass() {
      try {
        const data = await fetchWithCache("/api/glonass");
        setRaw(data);
      } catch (err) {
        console.error("Glonass fetch error:", err);
        toast.error("Failed to load Glonass data", { description: err.message });
      } finally {
        if (!hasLoadedOnce.current) {
          onLoaded?.();
          hasLoadedOnce.current = true;
        }
      }
    }
    fetchGlonass();
  }, [onLoaded]);

  useEffect(() => {
    if (meshRef.current && raw.length > 0) {
      temp.rotation.set(0, 0, 0);
      raw.forEach((s, i) => {
        temp.scale.set(1, 1, 1);
        temp.position.set(s.cartesian.x * SCALE, s.cartesian.y * SCALE, s.cartesian.z * SCALE);
        temp.updateMatrix();
        meshRef.current.setMatrixAt(i, temp.matrix);
      });
      meshRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [raw]);

  const onPointerOver = useCallback((e) => {
    e.stopPropagation();
    if (!meshRef.current || raw.length === 0) return;
    const id = e.instanceId;
    if (hoveredIdx.current === id) return;

    if (hoveredIdx.current !== null && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
    }
    const newSat = raw[id];
    if (newSat) {
      temp.scale.set(SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE);
      temp.position.set(newSat.cartesian.x * SCALE, newSat.cartesian.y * SCALE, newSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(id, temp.matrix);
    }
    meshRef.current.instanceMatrix.needsUpdate = true;
    hoveredIdx.current = id;
    document.body.style.cursor = 'pointer';
  }, [raw, temp]);

  const onPointerOut = useCallback((e) => {
    if (hoveredIdx.current !== null && meshRef.current && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
      meshRef.current.instanceMatrix.needsUpdate = true;
      hoveredIdx.current = null;
    }
    document.body.style.cursor = 'auto';
  }, [raw, temp]);

  return (
    <instancedMesh key={`glonass-${raw.length}`} ref={meshRef} args={[null, null, raw.length]} visible={visible}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onClick={async (e) => {
        e.stopPropagation();
        const sat = raw[e.instanceId];
        const info = await fetchWithCache(`/api/satinfo?satnum=${sat.satnum}`);
        setSelectedSatellite({ ...info, latitude: sat.latitude, longitude: sat.longitude, altitude: sat.altitude });
      }}
    >
      <sphereGeometry args={[SATELLITE_SIZE, 8, 8]} />
      <meshBasicMaterial color={SATELLITE_COLORS.Glonass} />
    </instancedMesh>
  );
}

/* -------------------- GPS HANDLER -------------------- */
function GPSMarkers({ visible, setSelectedSatellite, onLoaded }) {
  const meshRef = useRef();
  const [temp] = useState(() => new THREE.Object3D());
  const [raw, setRaw] = useState([]);
  const hoveredIdx = useRef(null);
  const hasLoadedOnce = useRef(false);

  useEffect(() => {
    async function fetchGPS() {
      try {
        const data = await fetchWithCache("/api/gps");
        setRaw(data);
      } catch (err) {
        console.error("GPS fetch error:", err);
        toast.error("Failed to load GPS data", { description: err.message });
      } finally {
        if (!hasLoadedOnce.current) {
          onLoaded?.();
          hasLoadedOnce.current = true;
        }
      }
    }
    fetchGPS();
  }, [onLoaded]);

  useEffect(() => {
    if (meshRef.current && raw.length > 0) {
      temp.rotation.set(0, 0, 0);
      raw.forEach((s, i) => {
        temp.scale.set(1, 1, 1);
        temp.position.set(s.cartesian.x * SCALE, s.cartesian.y * SCALE, s.cartesian.z * SCALE);
        temp.updateMatrix();
        meshRef.current.setMatrixAt(i, temp.matrix);
      });
      meshRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [raw]);

  const onPointerOver = useCallback((e) => {
    e.stopPropagation();
    if (!meshRef.current || raw.length === 0) return;
    const id = e.instanceId;
    if (hoveredIdx.current === id) return;

    if (hoveredIdx.current !== null && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
    }
    const newSat = raw[id];
    if (newSat) {
      temp.scale.set(SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE);
      temp.position.set(newSat.cartesian.x * SCALE, newSat.cartesian.y * SCALE, newSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(id, temp.matrix);
    }
    meshRef.current.instanceMatrix.needsUpdate = true;
    hoveredIdx.current = id;
    document.body.style.cursor = 'pointer';
  }, [raw, temp]);

  const onPointerOut = useCallback((e) => {
    if (hoveredIdx.current !== null && meshRef.current && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
      meshRef.current.instanceMatrix.needsUpdate = true;
      hoveredIdx.current = null;
    }
    document.body.style.cursor = 'auto';
  }, [raw, temp]);

  return (
    <instancedMesh key={`gps-${raw.length}`} ref={meshRef} args={[null, null, raw.length]} visible={visible}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onClick={async (e) => {
        e.stopPropagation();
        const sat = raw[e.instanceId];
        const info = await fetchWithCache(`/api/satinfo?satnum=${sat.satnum}`);
        setSelectedSatellite({ ...info, latitude: sat.latitude, longitude: sat.longitude, altitude: sat.altitude });
      }}
    >
      <sphereGeometry args={[SATELLITE_SIZE, 8, 8]} />
      <meshBasicMaterial color={SATELLITE_COLORS.GPS} />
    </instancedMesh>
  );
}

/* -------------------- Iridium HANDLER -------------------- */
function IridiumMarkers({ visible, setSelectedSatellite, onLoaded }) {
  const meshRef = useRef();
  const [temp] = useState(() => new THREE.Object3D());
  const [raw, setRaw] = useState([]);
  const hoveredIdx = useRef(null);
  const hasLoadedOnce = useRef(false);

  useEffect(() => {
    async function fetchIridium() {
      try {
        const data = await fetchWithCache("/api/iridium");
        setRaw(data);
      } catch (err) {
        console.error("Iridium fetch error:", err);
        toast.error("Failed to load Iridium data", { description: err.message });
      } finally {
        if (!hasLoadedOnce.current) {
          onLoaded?.();
          hasLoadedOnce.current = true;
        }
      }
    }
    fetchIridium();
  }, [onLoaded]);

  useEffect(() => {
    if (meshRef.current && raw.length > 0) {
      temp.rotation.set(0, 0, 0);
      raw.forEach((s, i) => {
        temp.scale.set(1, 1, 1);
        temp.position.set(s.cartesian.x * SCALE, s.cartesian.y * SCALE, s.cartesian.z * SCALE);
        temp.updateMatrix();
        meshRef.current.setMatrixAt(i, temp.matrix);
      });
      meshRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [raw]);

  const onPointerOver = useCallback((e) => {
    e.stopPropagation();
    if (!meshRef.current || raw.length === 0) return;
    const id = e.instanceId;
    if (hoveredIdx.current === id) return;

    if (hoveredIdx.current !== null && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
    }
    const newSat = raw[id];
    if (newSat) {
      temp.scale.set(SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE);
      temp.position.set(newSat.cartesian.x * SCALE, newSat.cartesian.y * SCALE, newSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(id, temp.matrix);
    }
    meshRef.current.instanceMatrix.needsUpdate = true;
    hoveredIdx.current = id;
    document.body.style.cursor = 'pointer';
  }, [raw, temp]);

  const onPointerOut = useCallback((e) => {
    if (hoveredIdx.current !== null && meshRef.current && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
      meshRef.current.instanceMatrix.needsUpdate = true;
      hoveredIdx.current = null;
    }
    document.body.style.cursor = 'auto';
  }, [raw, temp]);

  return (
    <instancedMesh key={`iridium-${raw.length}`} ref={meshRef} args={[null, null, raw.length]} visible={visible}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onClick={async (e) => {
        e.stopPropagation();
        const sat = raw[e.instanceId];
        const info = await fetchWithCache(`/api/satinfo?satnum=${sat.satnum}`);
        setSelectedSatellite({ ...info, latitude: sat.latitude, longitude: sat.longitude, altitude: sat.altitude });
      }}
    >
      <sphereGeometry args={[SATELLITE_SIZE, 8, 8]} />
      <meshBasicMaterial color={SATELLITE_COLORS.Iridium} />
    </instancedMesh>
  );
}


/* -------------------- OneWeb HANDLER -------------------- */
function OneWebMarkers({ visible, setSelectedSatellite, onLoaded }) {
  const meshRef = useRef();
  const [temp] = useState(() => new THREE.Object3D());
  const [raw, setRaw] = useState([]);
  const hoveredIdx = useRef(null);
  const hasLoadedOnce = useRef(false);

  useEffect(() => {
    async function fetchOneWeb() {
      try {
        const data = await fetchWithCache("/api/oneweb");
        setRaw(data);
      } catch (err) {
        console.error("OneWeb fetch error:", err);
        toast.error("Failed to load OneWeb data", { description: err.message });
      } finally {
        if (!hasLoadedOnce.current) {
          onLoaded?.();
          hasLoadedOnce.current = true;
        }
      }
    }
    fetchOneWeb();
  }, [onLoaded]);

  useEffect(() => {
    if (meshRef.current && raw.length > 0) {
      temp.rotation.set(0, 0, 0);
      raw.forEach((s, i) => {
        temp.scale.set(1, 1, 1);
        temp.position.set(s.cartesian.x * SCALE, s.cartesian.y * SCALE, s.cartesian.z * SCALE);
        temp.updateMatrix();
        meshRef.current.setMatrixAt(i, temp.matrix);
      });
      meshRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [raw]);

  const onPointerOver = useCallback((e) => {
    e.stopPropagation();
    if (!meshRef.current || raw.length === 0) return;
    const id = e.instanceId;
    if (hoveredIdx.current === id) return;

    if (hoveredIdx.current !== null && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
    }
    const newSat = raw[id];
    if (newSat) {
      temp.scale.set(SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE);
      temp.position.set(newSat.cartesian.x * SCALE, newSat.cartesian.y * SCALE, newSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(id, temp.matrix);
    }
    meshRef.current.instanceMatrix.needsUpdate = true;
    hoveredIdx.current = id;
    document.body.style.cursor = 'pointer';
  }, [raw, temp]);

  const onPointerOut = useCallback((e) => {
    if (hoveredIdx.current !== null && meshRef.current && raw[hoveredIdx.current]) {
      const oldSat = raw[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
      meshRef.current.instanceMatrix.needsUpdate = true;
      hoveredIdx.current = null;
    }
    document.body.style.cursor = 'auto';
  }, [raw, temp]);

  return (
    <instancedMesh key={`oneweb-${raw.length}`} ref={meshRef} args={[null, null, raw.length]} visible={visible}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onClick={async (e) => {
        e.stopPropagation();
        const sat = raw[e.instanceId];
        const info = await fetchWithCache(`/api/satinfo?satnum=${sat.satnum}`);
        setSelectedSatellite({ ...info, latitude: sat.latitude, longitude: sat.longitude, altitude: sat.altitude });
      }}
    >
      <sphereGeometry args={[SATELLITE_SIZE, 8, 8]} />
      <meshBasicMaterial color={SATELLITE_COLORS.OneWeb} />
    </instancedMesh>
  );
}
/* -------------------- Active HANDLER -------------------- */
function TLEMarkers({ visible, selectedCountries, selectedRegime, selectedPayloadType, setSelectedSatellite, onLoaded }) {
  const meshRef = useRef();
  const [data, setData] = useState([]);
  const hoveredIdx = useRef(null);
  const hasLoadedOnce = useRef(false);

  useEffect(() => {
    async function fetchActive() {
      try {
        const res = await fetchWithCache("/api/active");
        setData(res);
        TLEMarkers.cachedData = res;
      } catch (err) {
        console.error("TLE fetch error:", err);
      } finally {
        if (!hasLoadedOnce.current) {
          onLoaded?.();
          hasLoadedOnce.current = true;
        }
      }
    }
    fetchActive();
  }, [onLoaded]);

  const filtered = Array.isArray(data) ? data.filter(
    (s) =>
      s &&
      s.cartesian &&
      s.cartesian.x !== undefined &&
      (selectedCountries.length === 0 ||
        selectedCountries.includes(s.country?.toUpperCase())) &&
      (selectedRegime === "All" || s.orbit_regime === selectedRegime) &&
      (selectedPayloadType === "All" || s.payload_type === selectedPayloadType)
  ) : [];

  const [temp] = useState(() => new THREE.Object3D());

  useEffect(() => {
    if (meshRef.current && data.length > 0) {
      temp.rotation.set(0, 0, 0);
      filtered.forEach((s, i) => {
        temp.scale.set(1, 1, 1);
        temp.position.set(s.cartesian.x * SCALE, s.cartesian.y * SCALE, s.cartesian.z * SCALE);
        temp.updateMatrix();
        meshRef.current.setMatrixAt(i, temp.matrix);
      });
      meshRef.current.count = filtered.length;
      meshRef.current.instanceMatrix.needsUpdate = true;
    }
  }, [filtered, data.length]);

  const onPointerOver = useCallback((e) => {
    e.stopPropagation();
    if (!meshRef.current || filtered.length === 0) return;
    const id = e.instanceId;
    if (hoveredIdx.current === id) return;

    if (hoveredIdx.current !== null && filtered[hoveredIdx.current]) {
      const oldSat = filtered[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
    }
    const newSat = filtered[id];
    if (newSat) {
      temp.scale.set(SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE, SATELLITE_HOVER_SCALE);
      temp.position.set(newSat.cartesian.x * SCALE, newSat.cartesian.y * SCALE, newSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(id, temp.matrix);
    }
    meshRef.current.instanceMatrix.needsUpdate = true;
    hoveredIdx.current = id;
    document.body.style.cursor = 'pointer';
  }, [filtered, temp]);

  const onPointerOut = useCallback((e) => {
    if (hoveredIdx.current !== null && meshRef.current && filtered[hoveredIdx.current]) {
      const oldSat = filtered[hoveredIdx.current];
      temp.scale.set(1, 1, 1);
      temp.position.set(oldSat.cartesian.x * SCALE, oldSat.cartesian.y * SCALE, oldSat.cartesian.z * SCALE);
      temp.updateMatrix();
      meshRef.current.setMatrixAt(hoveredIdx.current, temp.matrix);
      meshRef.current.instanceMatrix.needsUpdate = true;
      hoveredIdx.current = null;
    }
    document.body.style.cursor = 'auto';
  }, [filtered, temp]);

  return (
    <instancedMesh key={`tle-${data.length}`} ref={meshRef} args={[null, null, data.length]} visible={visible}
      onPointerOver={onPointerOver}
      onPointerOut={onPointerOut}
      onClick={async (e) => {
        e.stopPropagation();
        const sat = filtered[e.instanceId];
        if (!sat) return;
        const info = await fetchWithCache(`/api/satinfo?satnum=${sat.satnum}`);
        setSelectedSatellite({ ...info, latitude: sat.latitude, longitude: sat.longitude, altitude: sat.altitude });
      }}
    >
      <sphereGeometry args={[SATELLITE_SIZE, 8, 8]} />
      <meshBasicMaterial color={SATELLITE_COLORS.TLE} />
    </instancedMesh>
  );
}
TLEMarkers.cachedData = [];

/* -------------------- LIVE SATELLITE STATS -------------------- */
function LiveStats({ satelliteData, isExpanded, onToggle }) {
  const [stats, setStats] = useState({
    lat: 0, lon: 0, alt: 0,
    kmps: 0, mph: 0,
    apogee: 0, perigee: 0,
    inc: 0, ecc: 0, raan: 0
  });

  useEffect(() => {
    if (!satelliteData?.line1 || !satelliteData?.line2) return;

    const satrec = satellite.twoline2satrec(satelliteData.line1, satelliteData.line2);

    const update = () => {
      const now = new Date();
      const gmst = satellite.gstime(now);
      const pv = satellite.propagate(satrec, now);

      if (pv && pv.position && pv.velocity) {
        // Geodetic position
        const gd = satellite.eciToGeodetic(pv.position, gmst);
        const lat = satellite.radiansToDegrees(gd.latitude);
        const lon = satellite.radiansToDegrees(gd.longitude);
        const alt = gd.height;

        // Velocity
        const { x, y, z } = pv.velocity;
        const kmps = Math.sqrt(x * x + y * y + z * z);
        const mph = kmps * 2236.94;

        // Orbital elements (from satrec)
        const eccentricity = satrec.ecco;
        const inclination = satellite.radiansToDegrees(satrec.inclno);
        const raan = satellite.radiansToDegrees(satrec.nodeo);

        // Apogee/Perigee calculation (Mean Motion rad/sec)
        const meanMotionRadSec = (satrec.no / 60);
        const MU = 398600.4418;
        const semiMajorAxis = Math.pow(MU / (meanMotionRadSec * meanMotionRadSec), 1 / 3);
        const apogee = (semiMajorAxis * (1 + eccentricity)) - EARTH_RADIUS_KM;
        const perigee = (semiMajorAxis * (1 - eccentricity)) - EARTH_RADIUS_KM;

        setStats({
          lat, lon, alt,
          kmps, mph,
          apogee, perigee,
          inc: inclination,
          ecc: eccentricity,
          raan
        });
      }
    };

    update();
    const interval = setInterval(update, 1000);
    return () => clearInterval(interval);
  }, [satelliteData]);

  return (
    <div className="space-y-4">
      {/* Primary Stats (2x2 Grid) */}
      <div className="grid grid-cols-2 gap-4 text-sm">
        <div className="glass-item p-3 rounded-xl">
          <span className="text-white/40 block text-[10px] uppercase mb-1">Launch Year</span>
          <span className="font-mono text-white text-base">{satelliteData.intldes_year || "Unknown"}</span>
        </div>
        <div className="glass-item p-3 rounded-xl">
          <span className="text-white/40 block text-[10px] uppercase mb-1">Altitude</span>
          <div className="flex items-baseline space-x-1">
            <span className="font-mono text-white text-base">{Math.round(stats.alt)}</span>
            <span className="text-[10px] text-white/30">KM</span>
          </div>
        </div>
        <div className="glass-item p-3 rounded-xl">
          <span className="text-white/40 block text-[10px] uppercase mb-1">Latitude</span>
          <span className="font-mono text-white text-base">{stats.lat.toFixed(4)}°</span>
        </div>
        <div className="glass-item p-3 rounded-xl">
          <span className="text-white/40 block text-[10px] uppercase mb-1">Longitude</span>
          <span className="font-mono text-white text-base">{stats.lon.toFixed(4)}°</span>
        </div>
      </div>

      {/* Accordion Toggle */}
      <button
        onClick={onToggle}
        className="w-full py-1.5 flex items-center justify-center space-x-2 text-[10px] uppercase tracking-[0.2em] font-bold text-white/20 hover:text-cyan-400/60 transition-colors group"
      >
        <div className="h-px flex-1 bg-white/5 group-hover:bg-cyan-500/20" />
        <span>{isExpanded ? "Minimize" : "Live Velocity & Orbit Specs"}</span>
        <svg
          className={`transition-transform duration-300 ${isExpanded ? 'rotate-180' : ''}`}
          width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
        <div className="h-px flex-1 bg-white/5 group-hover:bg-cyan-500/20" />
      </button>

      {/* Expanded Stats */}
      <AnimatePresence>
        {isExpanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden space-y-4"
          >
            {/* Velocity Section */}
            <div className="glass-item p-4 rounded-xl relative overflow-hidden group/vel">
              <div className="absolute top-0 left-0 w-1 h-full bg-emerald-500/30" />
              <span className="text-[9px] text-white/20 uppercase tracking-widest block mb-3 text-center">Current Orbital Velocity</span>
              <div className="flex justify-around items-center">
                <div className="text-center">
                  <div className="text-xl font-mono text-emerald-400">{stats.kmps.toFixed(3)}</div>
                  <div className="text-[9px] text-white/20 uppercase">KM/S</div>
                </div>
                <div className="h-8 w-px bg-white/10" />
                <div className="text-center">
                  <div className="text-xl font-mono text-emerald-400">{Math.round(stats.mph).toLocaleString()}</div>
                  <div className="text-[9px] text-white/20 uppercase">MPH</div>
                </div>
              </div>
            </div>

            {/* Orbit Parameters Section */}
            <div className="grid grid-cols-2 gap-4">
              <div className="glass-item p-3 rounded-xl border-t border-cyan-500/10">
                <span className="text-[9px] text-white/30 uppercase block mb-1">Apogee Altitude</span>
                <div className="flex items-baseline space-x-1">
                  <span className="text-sm font-mono text-cyan-400">{Math.round(stats.apogee)}</span>
                  <span className="text-[10px] text-white/20">KM</span>
                </div>
              </div>
              <div className="glass-item p-3 rounded-xl border-t border-emerald-500/10">
                <span className="text-[9px] text-white/30 uppercase block mb-1">Perigee Altitude</span>
                <div className="flex items-baseline space-x-1">
                  <span className="text-sm font-mono text-emerald-400">{Math.round(stats.perigee)}</span>
                  <span className="text-[10px] text-white/20">KM</span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 text-[9px] text-center uppercase tracking-widest text-white/30 border-t border-white/5 pt-4">
              <div className="flex flex-col">
                <span className="text-white/10 mb-1">Inclination</span>
                <span className="text-white/60">{stats.inc.toFixed(2)}°</span>
              </div>
              <div className="flex flex-col">
                <span className="text-white/10 mb-1">Eccentricity</span>
                <span className="text-white/60">{stats.ecc.toFixed(5)}</span>
              </div>
              <div className="flex flex-col">
                <span className="text-white/10 mb-1">RAAN</span>
                <span className="text-white/60">{stats.raan.toFixed(2)}°</span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* -------------------- ORBITAL PATH -------------------- */
function OrbitalPath({ selectedSatellite, constellationSats }) {
  const [paths, setPaths] = useState([]);

  useEffect(() => {
    const targets = constellationSats && constellationSats.length > 0
      ? constellationSats
      : (selectedSatellite ? [selectedSatellite] : []);

    if (targets.length === 0) {
      setPaths([]);
      return;
    }

    const allPaths = targets.map(sat => {
      if (!sat.line1 || !sat.line2) return null;

      const satrec = satellite.twoline2satrec(sat.line1, sat.line2);
      const pathPoints = [];
      const now = new Date();

      // Calculate orbital period from mean motion (satrec.no is in rad/min)
      const periodMinutes = (2 * Math.PI) / satrec.no;
      const stepSize = Math.max(1, Math.floor(periodMinutes / 60));

      for (let i = 0; i <= periodMinutes + stepSize; i += stepSize) {
        const time = new Date(now.getTime() + i * 60 * 1000);
        const gmst = satellite.gstime(time);
        const pv = satellite.propagate(satrec, time);

        if (pv?.position) {
          const gd = satellite.eciToGeodetic(pv.position, gmst);
          const lat = satellite.radiansToDegrees(gd.latitude);
          const lon = satellite.radiansToDegrees(gd.longitude);
          const alt = gd.height;
          const pos = getSatelliteCartesian(lat, lon, alt);
          pathPoints.push(new THREE.Vector3(pos.x * SCALE, pos.y * SCALE, pos.z * SCALE));
        }
      }
      return pathPoints;
    }).filter(p => p && p.length >= 2);

    setPaths(allPaths);
  }, [selectedSatellite, constellationSats]);

  if (paths.length === 0) return null;

  return (
    <group>
      {paths.map((points, idx) => (
        <group key={idx}>
          {/* Outer Glow */}
          <Line
            points={points}
            color="#00ffff"
            lineWidth={idx === 0 && !constellationSats ? 4 : 2}
            transparent
            opacity={idx === 0 && !constellationSats ? 0.15 : 0.05}
          />
          {/* Middle Glow */}
          <Line
            points={points}
            color="#00ffff"
            lineWidth={idx === 0 && !constellationSats ? 2 : 1}
            transparent
            opacity={idx === 0 && !constellationSats ? 0.3 : 0.1}
          />
          {/* Core Line */}
          <Line
            points={points}
            color="#ffffff"
            lineWidth={0.5}
            transparent
            opacity={idx === 0 && !constellationSats ? 0.8 : 0.4}
          />
        </group>
      ))}
    </group>
  );
}

/* -------------------- GLOBAL SEARCH -------------------- */
/* -------------------- GLOBAL SEARCH -------------------- */
function GlobalSearch({ setSelectedSatellite, setIsFollowing, className = "" }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [showDropdown, setShowDropdown] = useState(false);

  useEffect(() => {
    if (query.length < 2) {
      setResults([]);
      setShowDropdown(false);
      return;
    }

    const delayDebounceFn = setTimeout(async () => {
      setIsSearching(true);
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(query)}`);
        const data = await res.json();
        setResults(data);
        setShowDropdown(true);
      } catch (err) {
        console.error("Search error:", err);
        toast.error("Search failed", { description: err.message });
      } finally {
        setIsSearching(false);
      }
    }, 300);

    return () => clearTimeout(delayDebounceFn);
  }, [query]);

  return (
    <div className={`relative pointer-events-auto ${className}`}>
      <div className="relative group/search">
        <input
          type="text"
          placeholder="Search Satellites..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => query.length >= 2 && setShowDropdown(true)}
          className="
            w-full bg-black/40 backdrop-blur-xl border border-white/10 rounded-2xl px-5 py-3 text-sm text-white
            focus:outline-none focus:border-cyan-500/50 focus:ring-1 focus:ring-cyan-500/20
            transition-all placeholder:text-white/20 shadow-2xl
          "
        />
        <div className="absolute right-4 top-1/2 -translate-y-1/2 flex items-center space-x-2">
          {isSearching ? (
            <div className="w-3 h-3 border-2 border-cyan-500/30 border-t-cyan-500 rounded-full animate-spin" />
          ) : (
            <svg
              className="text-white/20 group-focus-within/search:text-cyan-500/50 transition-colors"
              width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
            >
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
          )}
        </div>
      </div>

      <AnimatePresence>
        {showDropdown && results.length > 0 && (
          <motion.div
            initial={{ opacity: 0, y: -10, scale: 0.95 }}
            animate={{ opacity: 1, y: 8, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.95 }}
            className="
              absolute top-full left-0 right-0 
              bg-[#0a0a0a] border border-white/10 rounded-2xl 
              overflow-hidden shadow-[0_25px_60px_rgba(0,0,0,0.9)] 
              z-50 py-2 border-t-cyan-500/30
            "
          >
            {results.map((sat) => (
              <button
                key={sat.satnum}
                onClick={async () => {
                  try {
                    const info = await fetchWithCache(`/api/satinfo?satnum=${sat.satnum}`);
                    setSelectedSatellite(info);
                    setIsFollowing(true);
                    setShowDropdown(false);
                    setQuery("");
                  } catch (err) {
                    console.error("Search selection error:", err);
                    toast.error("Failed to load satellite details");
                  }
                }}
                className="
                  w-full px-5 py-3 text-left hover:bg-white/5 transition-colors
                  flex items-center justify-between group
                "
              >
                <div className="flex flex-col">
                  <span className="text-sm font-medium text-white/80 group-hover:text-cyan-400 transition-colors line-clamp-1">
                    {sat.name}
                  </span>
                  <span className="text-[10px] text-white/30 uppercase tracking-widest">
                    NORAD {sat.satnum}
                  </span>
                </div>
                <svg
                  className="text-white/0 group-hover:text-cyan-500/50 transition-all -translate-x-2 group-hover:translate-x-0"
                  width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
                >
                  <path d="M5 12h14M12 5l7 7-7 7" />
                </svg>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/* -------------------- CONJUNCTION DASHBOARD -------------------- */
function ConjunctionDashboard({ conjunctions, setSelectedSatellite }) {
  if (conjunctions.length === 0) return null;

  return (
    <motion.div
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      className="fixed top-24 right-6 w-64 z-40 space-y-3 pointer-events-auto"
    >
      <div className="glass-panel p-4 rounded-2xl border-rose-500/30">
        <div className="flex items-center space-x-2 mb-3 border-b border-white/10 pb-2">
          <div className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shadow-[0_0_8px_rgba(244,63,94,0.6)]" />
          <h3 className="text-[10px] uppercase tracking-widest font-bold text-rose-400">Proximity Warnings</h3>
        </div>

        <div className="space-y-3">
          {conjunctions.map((con, i) => (
            <div key={i} className="flex flex-col space-y-1">
              <div className="flex justify-between items-center text-[11px]">
                <span className="text-white/60 truncate max-w-[80px]">{con.sat1.name}</span>
                <span className="text-rose-400 font-mono">↔ {con.distance.toFixed(1)}km</span>
                <span className="text-white/60 truncate max-w-[80px] text-right">{con.sat2.name}</span>
              </div>
              <button
                onClick={() => setSelectedSatellite(con.sat2)}
                className="text-[9px] text-white/20 hover:text-cyan-400 transition-colors uppercase text-center py-1 border border-white/5 rounded mt-1 bg-white/5"
              >
                Inspect Threat
              </button>
            </div>
          ))}
        </div>
      </div>
    </motion.div>
  );
}

/* -------------------- ZOOM HANDLER -------------------- */
function CameraHandler({ selectedSatellite, isFollowing, setIsFollowing, earthRef }) {
  const { camera } = useThree();
  const [zoom, setZoom] = useState(6);
  const [followDistance, setFollowDistance] = useState(1.5); // Distance from satellite when following
  const satrecRef = useRef(null);

  useEffect(() => {
    if (selectedSatellite?.line1 && selectedSatellite?.line2) {
      satrecRef.current = satellite.twoline2satrec(selectedSatellite.line1, selectedSatellite.line2);
    } else {
      satrecRef.current = null;
    }
  }, [selectedSatellite]);

  const targetLookAt = useRef(new THREE.Vector3(0, 0, 0));
  const currentLookAt = useRef(new THREE.Vector3(0, 0, 0));
  const targetCameraPos = useRef(new THREE.Vector3(0, 0, 6));

  useFrame((state, delta) => {
    if (isFollowing && satrecRef.current) {
      const nowDate = new Date();
      const gmst = satellite.gstime(nowDate);
      const pv = satellite.propagate(satrecRef.current, nowDate);

      if (pv?.position) {
        const gd = satellite.eciToGeodetic(pv.position, gmst);
        const lat = satellite.radiansToDegrees(gd.latitude);
        const lon = satellite.radiansToDegrees(gd.longitude);
        const alt = gd.height;
        const pos = getSatelliteCartesian(lat, lon, alt);

        let satPos = new THREE.Vector3(pos.x * SCALE, pos.y * SCALE, pos.z * SCALE);

        // Convert from local Earth space to world space if Earth has been rotated
        if (earthRef?.current) {
          satPos.applyEuler(earthRef.current.rotation);
        }

        targetLookAt.current.copy(satPos);

        // Calculate target camera position: behind the satellite relative to Earth center
        const dirFromCenter = satPos.clone().normalize();
        targetCameraPos.current.copy(satPos).add(dirFromCenter.multiplyScalar(followDistance));
      }
    } else {
      targetLookAt.current.set(0, 0, 0);
      // In free mode, we use the current camera position but let it be zoomable
      targetCameraPos.current.copy(camera.position).normalize().multiplyScalar(zoom);
    }

    // Smoothly lerp the lookAt target
    currentLookAt.current.lerp(targetLookAt.current, 0.1);
    camera.lookAt(currentLookAt.current);

    // Smoothly lerp camera position
    camera.position.lerp(targetCameraPos.current, 0.08);
  });

  useEffect(() => {
    const onWheel = (e) => {
      e.preventDefault();
      if (isFollowing) {
        setFollowDistance(prev => {
          const newDist = prev + e.deltaY * 0.002;
          return Math.min(5, Math.max(0.1, newDist));
        });
      } else {
        setZoom(prev => {
          const newZoom = prev + e.deltaY * 0.01;
          return Math.min(25, Math.max(3, newZoom));
        });
      }
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, [camera, isFollowing]);

  return null;
}

/* -------------------- MAIN PAGE -------------------- */
function GlobeContent() {
  const CRITICAL_LOADS = 3; // Earth, ISS, Starlink

  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  const [remainingLoads, setRemainingLoads] = useState(CRITICAL_LOADS);
  const [isLoading, setIsLoading] = useState(true);
  const [shouldRenderLoader, setShouldRenderLoader] = useState(true);
  const [loadingStep, setLoadingStep] = useState(0);


  const onLoaded = useCallback((isCritical = false) => {
    if (!isCritical) return;
    console.log("%c onLoaded CALLED", "color: yellow; font-weight: bold;");
    setRemainingLoads(prev => {
      console.log("Remaining before:", prev, " → after:", prev - 1);
      return Math.max(0, prev - 1);
    });
  }, []);

  useEffect(() => {
    // Reveal lines one by one while loading
    const timers = [
      setTimeout(() => setLoadingStep(1), 700),
      setTimeout(() => setLoadingStep(2), 1400),
      setTimeout(() => setLoadingStep(3), 2100),
    ];

    return () => timers.forEach(clearTimeout);
  }, []);


  useEffect(() => {
    if (remainingLoads === 0) {
      // start fade-out
      setIsLoading(false);

      // wait for CSS transition before unmount
      setTimeout(() => setShouldRenderLoader(false), 700);
    }
  }, [remainingLoads]);


  const [showISS, setShowISS] = useState(true);
  const [showStarlink, setShowStarlink] = useState(true);
  const [showBeidou, setShowBeidou] = useState(true);
  const [showGlobalStar, setShowGlobalStar] = useState(true);
  const [showGlonass, setShowGlonass] = useState(true);
  const [showGPS, setShowGPS] = useState(true);
  const [showIridium, setShowIridium] = useState(true);
  const [showOneWeb, setShowOneWeb] = useState(true);
  const [showTLE, setShowTLE] = useState(true);
  const [filterOptions, setFilterOptions] = useState([]);
  const [selectedCountries, setSelectedCountries] = useState([]);
  const [selectedRegime, setSelectedRegime] = useState("All");
  const [selectedSatellite, setSelectedSatellite] = useState(null);
  const [panelOpen, setPanelOpen] = useState(false); // Controlled by accordion in satellite info
  const [menuOpen, setMenuOpen] = useState(true); // Renamed from panelOpen for the left menu
  const [userLocation, setUserLocation] = useState(null);
  const [isFollowing, setIsFollowing] = useState(false);
  const [selectedPayloadType, setSelectedPayloadType] = useState("All");
  const [constellationSats, setConstellationSats] = useState([]);
  const [reentryOpen, setReentryOpen] = useState(false);
  const [isReentryLoading, setIsReentryLoading] = useState(false);
  const [reentryData, setReentryData] = useState([]);
  const [loadingConstellation, setLoadingConstellation] = useState(null);
  const [isPredicting, setIsPredicting] = useState(false);
  const [prediction, setPrediction] = useState(null);

  const earthRef = useRef(null);

  useEffect(() => {
    if (reentryOpen) {
      setIsReentryLoading(true);
      fetchWithCache("/api/reentry")
        .then(data => setReentryData(data))
        .catch(err => console.error("Reentry fetch error:", err))
        .finally(() => setIsReentryLoading(false));
    }
  }, [reentryOpen]);

  const handleSatelliteSelect = useCallback((sat) => {
    setSelectedSatellite(sat);
    if (sat) {
      setIsFollowing(true);
    } else {
      setIsFollowing(false);
    }
  }, []);

  const handleShowConstellation = async (constellationId) => {
    if (loadingConstellation === constellationId) {
      setConstellationSats([]);
      setLoadingConstellation(null);
      return;
    }

    setLoadingConstellation(constellationId);
    try {
      const res = await fetchWithCache(`/api/${constellationId}`);
      // Show first 50 sats for performance
      const sampled = res.slice(0, 50);
      const fullSats = await Promise.all(
        sampled.map(async (s) => {
          try {
            return await fetchWithCache(`/api/satinfo?satnum=${s.satnum}`);
          } catch (e) {
            console.error(`Error fetching sat ${s.satnum}:`, e);
            return null;
          }
        })
      );
      setConstellationSats(fullSats.filter(Boolean));
    } catch (err) {
      console.error("Constellation fetch error:", err);
      setLoadingConstellation(null);
    }
  };

  useEffect(() => {
    setPrediction(null);
  }, [selectedSatellite]);

  const handlePredictPass = () => {
    if (!selectedSatellite || !selectedSatellite.line1 || !selectedSatellite.line2) {
      toast.error("Satellite TLE data missing");
      return;
    }

    setIsPredicting(true);
    if (!userLocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const loc = { lat: pos.coords.latitude, lon: pos.coords.longitude };
          setUserLocation(loc);
          const pass = predictNextPass(selectedSatellite.line1, selectedSatellite.line2, loc.lat, loc.lon);
          setPrediction(pass);
          setIsPredicting(false);
          if (pass) {
            toast.success(`Next overhead pass found!`);
          } else {
            toast.error("No passes found in the next 24 hours.");
          }
        },
        (err) => {
          console.error("Geolocation error:", err);
          toast.error("Geolocation failed", { description: err.message });
          setIsPredicting(false);
        }
      );
    } else {
      const pass = predictNextPass(selectedSatellite.line1, selectedSatellite.line2, userLocation.lat, userLocation.lon);
      setPrediction(pass);
      setIsPredicting(false);
      if (pass) {
        toast.success(`Next peak pass calculated.`);
      } else {
        toast.error("No passes found in the next 24 hours.");
      }
    }
  };
  const [isMobile, setIsMobile] = useState(false);

  useEffect(() => {
    const checkMobile = () => setIsMobile(window.innerWidth < 768);
    checkMobile();
    window.addEventListener('resize', checkMobile);
    return () => window.removeEventListener('resize', checkMobile);
  }, []);

  // Sync selectedSatellite to URL
  useEffect(() => {
    const params = new URLSearchParams(searchParams.toString());
    const currentSat = params.get("sat");
    const newSat = selectedSatellite?.satnum?.toString();

    if (newSat && newSat !== currentSat) {
      params.set("sat", newSat);
      window.history.replaceState(null, "", `${pathname}?${params.toString()}`);
    } else if (!newSat && currentSat) {
      params.delete("sat");
      const query = params.toString() ? `?${params.toString()}` : "";
      window.history.replaceState(null, "", `${pathname}${query}`);
    }
  }, [selectedSatellite, pathname, searchParams]);

  const [conjunctions, setConjunctions] = useState([]);

  // Check for conjunctions (near misses)
  useEffect(() => {
    const checkConjunctions = () => {
      if (!TLEMarkers.cachedData) return;

      const threshold = 100; // 100km
      const results = [];
      const sats = TLEMarkers.cachedData;

      // Sample-based check for performance (O(N^2) is too slow for 10,000 sats)
      // Check selected satellite vs all others first
      if (selectedSatellite && selectedSatellite.cartesian) {
        sats.forEach(other => {
          if (other.satnum === selectedSatellite.satnum) return;
          const dist = Math.sqrt(
            Math.pow(selectedSatellite.cartesian.x - other.cartesian.x, 2) +
            Math.pow(selectedSatellite.cartesian.y - other.cartesian.y, 2) +
            Math.pow(selectedSatellite.cartesian.z - other.cartesian.z, 2)
          );
          if (dist < threshold) {
            results.push({ sat1: selectedSatellite, sat2: other, distance: dist });
          }
        });
      }

      setConjunctions(results.slice(0, 5)); // Show top 5
    };

    const interval = setInterval(checkConjunctions, 10000); // Check every 10s
    return () => clearInterval(interval);
  }, [selectedSatellite]);

  // Deep linking: Load satellite from URL on mount
  useEffect(() => {
    const satnum = searchParams.get("sat");
    if (satnum) {
      async function fetchDeepLink() {
        try {
          const info = await fetchWithCache(`/api/satinfo?satnum=${satnum}`);
          setSelectedSatellite(info);
          setIsFollowing(true);
        } catch (err) {
          console.error("Deep link fetch error:", err);
          toast.error("Failed to load shared satellite", { description: err.message });
        }
      }
      fetchDeepLink();
    }
  }, []); // Only on mount


  const satelliteLayers = [
    { id: 'iss', label: 'ISS', state: showISS, setter: setShowISS, color: SATELLITE_COLORS.ISS },
    { id: 'starlink', label: 'Starlink', state: showStarlink, setter: setShowStarlink, color: SATELLITE_COLORS.Starlink },
    { id: 'beidou', label: 'Beidou', state: showBeidou, setter: setShowBeidou, color: SATELLITE_COLORS.Beidou },
    { id: 'globalstar', label: 'GlobalStar', state: showGlobalStar, setter: setShowGlobalStar, color: SATELLITE_COLORS.GlobalStar },
    { id: 'glonass', label: 'Glonass', state: showGlonass, setter: setShowGlonass, color: SATELLITE_COLORS.Glonass },
    { id: 'gps', label: 'GPS', state: showGPS, setter: setShowGPS, color: SATELLITE_COLORS.GPS },
    { id: 'iridium', label: 'Iridium', state: showIridium, setter: setShowIridium, color: SATELLITE_COLORS.Iridium },
    { id: 'oneweb', label: 'OneWeb', state: showOneWeb, setter: setShowOneWeb, color: SATELLITE_COLORS.OneWeb },
    { id: 'tle', label: 'Other Active', state: showTLE, setter: setShowTLE, color: SATELLITE_COLORS.TLE },
  ];

  //not used anymore
  useEffect(() => {
    async function fetchCountries() {
      try {
        const data = await fetchWithCache("/api/active");

        if (Array.isArray(data)) {
          const uniqueCountries = [
            ...new Set(data.map((s) => (s.country ? s.country.toUpperCase() : "UNK"))),
          ].sort();

          setFilterOptions(uniqueCountries);
        }
      } catch (err) {
        console.error("Country list fetch error:", err);
      }
    }
    fetchCountries();
  }, []);


  return (
    <div className="h-screen w-full relative overflow-hidden">
      <Header />
      {/* Removed floating search bars */}

      <AnimatePresence>
        {selectedSatellite && (
          <motion.div
            initial={{ opacity: 0, y: 100, x: "-50%" }}
            animate={{ opacity: 1, y: 0, x: "-50%" }}
            exit={{ opacity: 0, y: 100, x: "-50%" }}
            className="
              fixed bottom-8 left-1/2
              glass-panel text-white p-5 rounded-2xl shadow-2xl
              w-[90%] max-w-[380px] z-50
            "
          >
            <div className="flex justify-between items-start mb-4">
              <div>
                <h2 className="text-2xl font-bold tracking-tight">{selectedSatellite.name}</h2>
                <div className="flex items-center space-x-2">
                  <p className="text-white/50 text-sm">Orbital Parameters</p>
                  <button
                    onClick={() => setIsFollowing(!isFollowing)}
                    className={`
                      text-[10px] px-2 py-0.5 rounded-full border transition-all uppercase tracking-tighter
                      ${isFollowing
                        ? 'bg-cyan-500/20 border-cyan-500 text-cyan-400 shadow-[0_0_10px_rgba(0,163,255,0.3)]'
                        : 'bg-white/5 border-white/10 text-white/30 hover:text-white/60'}
                    `}
                  >
                    {isFollowing ? 'Target Locked' : 'Lock Target'}
                  </button>
                </div>
              </div>
              <button
                onClick={() => setSelectedSatellite(null)}
                className="hover:bg-white/10 p-1 rounded-full transition-colors"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="mb-4">
              <LiveStats
                satelliteData={selectedSatellite}
                isExpanded={panelOpen}
                onToggle={() => setPanelOpen(!panelOpen)}
              />
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* --- Satellite Control Center  --- */}
      <div className="fixed md:top-1/2 md:-translate-y-1/2 md:left-6 bottom-6 md:bottom-auto left-4 right-4 md:right-auto z-40 flex items-center md:flex-row flex-col-reverse pointer-events-none">
        <motion.div
          initial={false}
          animate={{
            x: menuOpen || isMobile ? 0 : -20,
            y: menuOpen || !isMobile ? 0 : 100,
            opacity: menuOpen ? 1 : 0,
            height: menuOpen ? "auto" : "0"
          }}
          className={`
            pointer-events-auto glass-panel md:rounded-3xl rounded-2xl overflow-hidden
            transition-all duration-500 ease-in-out
          `}
          style={{
            width: !isMobile ? (menuOpen ? "16rem" : "0") : "100%",
            boxShadow: menuOpen ? "0 20px 50px rgba(0,0,0,0.5)" : "none"
          }}
        >
          <div className="p-6 space-y-4 md:space-y-6">
            <div className="flex justify-between items-center border-b border-white/10 pb-4">
              <p className="text-[10px] text-white/40 leading-tight uppercase tracking-widest font-bold">Menu</p>
              <button
                onClick={() => setMenuOpen(false)}
                className="md:hidden text-white/40 hover:text-white"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            <GlobalSearch setSelectedSatellite={setSelectedSatellite} setIsFollowing={setIsFollowing} />

            <div className="pt-4 border-t border-white/10">
              <p className="text-[10px] text-white/40 leading-tight uppercase tracking-widest font-bold mb-4">Constellations</p>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-1 gap-x-4 gap-y-3">
              {satelliteLayers.map((layer) => (
                <div
                  key={layer.id}
                  className="flex items-center justify-between group cursor-pointer"
                  onClick={() => layer.setter(!layer.state)}
                >
                  <div className="flex items-center space-x-3">
                    <div
                      className="w-2 h-2 rounded-full shadow-[0_0_8px_rgba(255,255,255,0.5)]"
                      style={{
                        backgroundColor: layer.color,
                        boxShadow: layer.state ? `0 0 12px ${layer.color}` : 'none',
                        opacity: layer.state ? 1 : 0.3
                      }}
                    />
                    <span className={`text-sm transition-colors ${layer.state ? 'text-white' : 'text-white/30'}`}>
                      {layer.label}
                    </span>
                  </div>

                  <div className="flex items-center space-x-2">
                    {layer.id !== 'iss' && layer.id !== 'tle' && (
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleShowConstellation(layer.id);
                        }}
                        className={`
                          text-[8px] px-1.5 py-0.5 rounded border transition-all uppercase tracking-tighter
                          ${loadingConstellation === layer.id
                            ? 'bg-cyan-500/20 border-cyan-500 text-cyan-400'
                            : 'bg-white/5 border-white/10 text-white/30 hover:text-white/60'}
                        `}
                      >
                        {loadingConstellation === layer.id ? 'Hide Shell' : 'Show Shell'}
                      </button>
                    )}
                    <div className="relative inline-block w-8 h-4 transition duration-200 ease-in-out bg-white/10 rounded-full">
                      <input
                        type="checkbox"
                        checked={layer.state}
                        readOnly
                        className="absolute opacity-0 w-0 h-0"
                      />
                      <div
                        className={`absolute left-1 top-1 w-2 h-2 rounded-full transition-transform duration-200 ease-in-out ${layer.state ? 'translate-x-4' : 'bg-white/20'
                          }`}
                        style={{ backgroundColor: layer.state ? layer.color : undefined }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-4 border-t border-white/10">
              <p className="text-[10px] text-white/40 mb-2 uppercase tracking-widest font-bold">Orbit Regime</p>
              <div className="flex flex-wrap gap-2">
                {["All", "LEO", "MEO", "GEO"].map(regime => (
                  <button
                    key={regime}
                    onClick={() => setSelectedRegime(regime)}
                    className={`px-2 py-1 text-[10px] rounded-md border transition-all ${selectedRegime === regime ? 'border-cyan-500 bg-cyan-500/10 text-cyan-400' : 'border-white/10 text-white/40 hover:border-white/30'}`}
                  >
                    {regime}
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-6 border-t border-white/10">
              <button
                onClick={() => setReentryOpen(!reentryOpen)}
                className={`
                  w-full py-3 rounded-2xl flex items-center justify-center space-x-3 
                  transition-all duration-300 border
                  ${reentryOpen
                    ? 'bg-orange-500/20 border-orange-500/50 text-orange-400'
                    : 'bg-white/5 border-white/10 text-white/60 hover:bg-white/10 hover:text-white'}
                `}
              >
                <div className="relative">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={reentryOpen ? "animate-pulse" : ""}>
                    <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />
                  </svg>
                  {reentryOpen && <div className="absolute inset-0 bg-orange-400/20 blur-md rounded-full -z-10" />}
                </div>
                <span className="text-sm font-medium uppercase tracking-wider">Reentry Watch</span>
              </button>
            </div>
          </div>
        </motion.div>

        {/* Toggle button*/}
        <div className="flex md:flex-row flex-row-reverse items-center">
          <motion.button
            whileHover={{ scale: 1.1, x: !isMobile ? 5 : 0, y: isMobile ? -5 : 0 }}
            whileTap={{ scale: 0.9 }}
            onClick={() => setMenuOpen(!menuOpen)}
            className={`
              pointer-events-auto md:ml-2 ml-0 md:mt-0 mt-2 mb-4 md:mb-0 flex items-center justify-center
              md:w-10 md:h-24 w-12 h-12 glass-panel rounded-2xl md:rounded-2xl rounded-full text-white/60 hover:text-white
              transition-colors group
              ${menuOpen ? 'md:flex hidden' : 'flex'}
            `}
          >
            <div className="flex md:flex-col flex-row items-center md:space-y-1 space-x-1 md:space-x-0">
              <div className={`w-1 h-1 rounded-full bg-current transition-all ${menuOpen ? 'scale-150' : 'opacity-50'}`} />
              <div className={`w-1 h-1 rounded-full bg-current transition-all ${menuOpen ? 'scale-150' : 'opacity-50'}`} />
              <div className={`w-1 h-1 rounded-full bg-current transition-all ${menuOpen ? 'scale-150' : 'opacity-50'}`} />
            </div>
          </motion.button>

          {/* Custom Follow Toggle for Mobile */}
          {selectedSatellite && (
            <motion.button
              initial={{ opacity: 0, scale: 0.8 }}
              animate={{ opacity: 1, scale: 1 }}
              onClick={() => setIsFollowing(!isFollowing)}
              className={`
                md:hidden pointer-events-auto mr-4 mb-4 w-12 h-12 flex items-center justify-center rounded-full border transition-all
                ${isFollowing
                  ? 'bg-cyan-500/20 border-cyan-500 text-cyan-400 shadow-[0_0_15px_rgba(0,163,255,0.4)]'
                  : 'bg-black/40 border-white/10 text-white/40'}
              `}
            >
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="3" />
                <path d="M3 7V5a2 2 0 0 1 2-2h2" />
                <path d="M17 3h2a2 2 0 0 1 2 2v2" />
                <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
                <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
              </svg>
            </motion.button>
          )}
        </div>
      </div>

      {/* --- Reentry Watch Modal --- */}
      <AnimatePresence>
        {reentryOpen && (
          <motion.div
            initial={{ opacity: 0, x: -50, scale: 0.9 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: -50, scale: 0.9 }}
            className="
              fixed top-1/2 -translate-y-1/2 left-[calc(6rem+16rem)] z-40
              glass-panel w-80 h-[600px] overflow-hidden flex flex-col
              shadow-[0_20px_80px_rgba(0,0,0,0.8)] border border-orange-500/20
            "
          >
            <div className="p-6 border-b border-white/10 flex justify-between items-center group">
              <div>
                <h3 className="text-orange-400 font-bold uppercase tracking-widest text-xs">Danger Zone</h3>
                <h2 className="text-xl font-bold text-white">Reentry Watch</h2>
              </div>
              <button
                onClick={() => setReentryOpen(false)}
                className="text-white/20 hover:text-white transition-colors"
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M18 6L6 18M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-2 custom-scrollbar">
              {isReentryLoading ? (
                <div className="h-full flex flex-col items-center justify-center space-y-4 opacity-50">
                  <div className="w-8 h-8 border-2 border-orange-500/30 border-t-orange-500 rounded-full animate-spin" />
                  <p className="text-[10px] uppercase tracking-widest">Scanning Decay Rates...</p>
                </div>
              ) : (
                reentryData.map((sat, i) => (
                  <button
                    key={sat.satnum}
                    onClick={async () => {
                      const info = await fetchWithCache(`/api/satinfo?satnum=${sat.satnum}`);
                      setSelectedSatellite({ ...info, ...sat });
                      setIsFollowing(true);
                    }}
                    className="
                      w-full p-4 rounded-2xl bg-white/5 border border-white/5 
                      hover:bg-orange-500/10 hover:border-orange-500/30 
                      transition-all text-left group
                    "
                  >
                    <div className="flex justify-between items-start mb-1">
                      <span className="text-sm font-bold text-white/80 group-hover:text-white truncate">
                        {sat.name}
                      </span>
                      <span className="text-[10px] font-mono text-orange-500/80">
                        #{i + 1}
                      </span>
                    </div>
                    <div className="flex justify-between items-end">
                      <div className="space-y-0.5">
                        <div className="text-[9px] text-white/30 uppercase tracking-tighter">Decay Rate</div>
                        <div className="text-xs font-mono text-orange-400/60">{sat.decay.toFixed(6)}</div>
                      </div>
                      <div className="text-right">
                        <div className="text-[9px] text-white/30 uppercase tracking-tighter">Altitude</div>
                        <div className="text-xs font-mono">{Math.round(sat.altitude)} km</div>
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="p-4 bg-orange-500/5 border-t border-white/5">
              <p className="text-[9px] text-white/20 leading-relaxed uppercase tracking-wider text-center">
                * Satellites sorted by First Derivative of Mean Motion (Drag Coefficient)
              </p>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <Footer />
      <ConjunctionDashboard conjunctions={conjunctions} setSelectedSatellite={setSelectedSatellite} />

      {/* --- Loading Overlay --- */}
      {
        shouldRenderLoader && (
          <div
            className="fixed inset-0 bg-black text-white 
               flex flex-col items-center justify-center
               transition-opacity duration-700 
               z-50"
            style={{
              opacity: isLoading ? 1 : 0,
              pointerEvents: isLoading ? "auto" : "none",
              willChange: "opacity",
              transform: "translateZ(0)"
            }}
          >
            {/* Loading Text */}
            <p className="serif-font text-xl mb-6 animate-pulse">Loading Vigil</p>

            {/* Animated Loader SVG */}
            <svg
              viewBox="0 0 57 60"
              xmlns="http://www.w3.org/2000/svg"
              stroke="hsla(0, 0%, 100%, 1.00)"
              width="60"
              height="60"
              className="mt-2"
            >
              <g fill="none" fillRule="evenodd">
                <g transform="translate(1 1)" strokeWidth="3">
                  <circle cx="0" cy="0" r="6" className="spinner-dot-1" />
                  <circle cx="0" cy="0" r="6" className="spinner-dot-2" />
                  <circle cx="0" cy="0" r="6" className="spinner-dot-3" />
                </g>
              </g>
            </svg>
          </div>
        )
      }




      {/* --- 3D Scene --- */}
      <Canvas
        camera={{ position: [0, 0, 6], fov: 45 }}
        onPointerMissed={() => handleSatelliteSelect(null)}
      >
        <color attach="background" args={["#000000"]} />
        <ambientLight intensity={0.1} color="#5ca9ff" />
        <directionalLight position={[3, 2, 5]} intensity={0.7} color="#7fc7ff" />

        <Suspense fallback={null}>
          <Earth ref={earthRef} isFollowing={isFollowing} onLoaded={() => onLoaded(true)}>
            <ISSMarker visible={showISS} setSelectedSatellite={handleSatelliteSelect} onLoaded={() => onLoaded(true)} />
            <StarlinkMarkers visible={showStarlink} setSelectedSatellite={handleSatelliteSelect} onLoaded={() => onLoaded(true)} />
            <BeidouMarkers visible={showBeidou} setSelectedSatellite={handleSatelliteSelect} onLoaded={() => onLoaded(false)} />
            <GlobalStarMarkers visible={showGlobalStar} setSelectedSatellite={handleSatelliteSelect} onLoaded={() => onLoaded(false)} />
            <GlonassMarkers visible={showGlonass} setSelectedSatellite={handleSatelliteSelect} onLoaded={() => onLoaded(false)} />
            <GPSMarkers visible={showGPS} setSelectedSatellite={handleSatelliteSelect} onLoaded={() => onLoaded(false)} />
            <IridiumMarkers visible={showIridium} setSelectedSatellite={handleSatelliteSelect} onLoaded={() => onLoaded(false)} />
            <OneWebMarkers visible={showOneWeb} setSelectedSatellite={handleSatelliteSelect} onLoaded={() => onLoaded(false)} />
            <TLEMarkers visible={showTLE} selectedCountries={selectedCountries} selectedRegime={selectedRegime} selectedPayloadType={selectedPayloadType} setSelectedSatellite={handleSatelliteSelect} onLoaded={() => onLoaded(false)} />
            <OrbitalPath selectedSatellite={selectedSatellite} constellationSats={constellationSats} />
          </Earth>
        </Suspense>

        <CameraHandler
          selectedSatellite={selectedSatellite}
          isFollowing={isFollowing}
          setIsFollowing={setIsFollowing}
          earthRef={earthRef}
        />
      </Canvas>
    </div >
  );
}

export default function GlobePage() {
  return (
    <Suspense>
      <GlobeContent />
    </Suspense>
  );
}

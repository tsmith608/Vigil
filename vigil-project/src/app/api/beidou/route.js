import { getSatelliteCartesian } from "@lib/propagate";
import { pool } from "@lib/db";
import * as satellite from "satellite.js";

// 🛰️ Change this line per constellation
const CONSTELLATION_NAME = "BEIDOU";
const FEED_URL = `https://celestrak.org/NORAD/elements/gp.php?GROUP=${CONSTELLATION_NAME.toLowerCase()}&FORMAT=tle`;

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"; // helps on some Windows setups

export async function GET() {
    try {
        console.log("📥 Loading BEIDOU TLEs from DB...");

        const res = await pool.query(`
        SELECT name, satnum, line1, line2, country, orbit_regime, payload_type
        FROM public.tles
        WHERE constellation = 'beidou'
        ORDER BY satnum
        `);

        const tles = res.rows.map(r => ({
            name: r.name,
            satnum: r.satnum,
            line1: r.line1,
            line2: r.line2,
            country: r.country,
            orbit_regime: r.orbit_regime,
            payload_type: r.payload_type,
        }));

        console.log(`📄 Retrieved ${tles.length} BEIDOU TLE entries from DB`);


        const nowDate = new Date();
        const gmst = satellite.gstime(nowDate);

        const propagated = tles
            .map((sat) => {
                try {
                    const satrec = satellite.twoline2satrec(sat.line1, sat.line2);
                    const pv = satellite.propagate(satrec, nowDate);
                    if (!pv?.position) return null;

                    const gd = satellite.eciToGeodetic(pv.position, gmst);
                    const latitude = satellite.radiansToDegrees(gd.latitude);
                    const longitude = satellite.radiansToDegrees(gd.longitude);
                    const altitude = gd.height;
                    const cartesian = getSatelliteCartesian(latitude, longitude, altitude);

                    return {
                        name: sat.name,
                        satnum: sat.satnum,
                        latitude,
                        longitude,
                        altitude,
                        cartesian,
                        country: sat.country,
                        orbit_regime: sat.orbit_regime,
                        payload_type: sat.payload_type,
                    };
                } catch (err) {
                    console.warn(`⚠️ Propagation failed for ${sat.name}: ${err.message}`);
                    return null;
                }
            })
            .filter(Boolean);

        console.log(`✅ Propagated ${propagated.length} ${CONSTELLATION_NAME} satellites`);
        return new Response(JSON.stringify(propagated), {
            status: 200,
            headers: { "Content-Type": "application/json" },
        });
    } catch (err) {
        console.error(`❌ ${CONSTELLATION_NAME} API error:`, err.message);
        return new Response(JSON.stringify({ error: err.message }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
        });
    }
}

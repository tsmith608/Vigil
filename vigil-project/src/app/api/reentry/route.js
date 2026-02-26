import { getSatelliteCartesian } from "@lib/propagate";
import { pool } from "@lib/db";
import * as satellite from "satellite.js";

export async function GET() {
    try {
        console.log("📥 Loading Reentry Watch TLEs from DB...");

        const res = await pool.query(`
        SELECT name, satnum, line1, line2
        FROM public.tles
        WHERE constellation = 'active'
        `);

        const tles = res.rows.map(r => {
            // Parse First Derivative of Mean Motion (ndot) from Line 1
            // Characters 34-43 in TLE line 1: .00016766
            // satellite.js also provides it as ndot
            const ndotStr = r.line1.substring(33, 43).trim();
            let decay = 0;
            if (ndotStr.startsWith('.')) {
                decay = parseFloat('0' + ndotStr);
            } else {
                decay = parseFloat(ndotStr);
            }

            return {
                name: r.name,
                satnum: r.satnum,
                line1: r.line1,
                line2: r.line2,
                decay: isNaN(decay) ? 0 : decay
            };
        });

        // Sort by highest decay rate
        const sortedTles = tles
            .filter(t => t.decay > 0)
            .sort((a, b) => b.decay - a.decay)
            .slice(0, 50);

        const nowDate = new Date();
        const gmst = satellite.gstime(nowDate);

        const propagated = sortedTles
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
                        decay: sat.decay
                    };
                } catch {
                    return null;
                }
            })
            .filter(Boolean);

        console.log(`✅ Identified ${propagated.length} reentry watch candidates`);

        return new Response(JSON.stringify(propagated), {
            status: 200,
            headers: { "Content-Type": "application/json" },
        });
    } catch (err) {
        console.error("❌ Reentry API error:", err.message);
        return new Response(JSON.stringify({ error: err.message }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
        });
    }
}

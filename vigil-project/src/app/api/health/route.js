import { pool } from "@lib/db";

export async function GET() {
    const diagnostics = {
        timestamp: new Date().toISOString(),
        env: {
            has_database_url: !!process.env.DATABASE_URL,
            has_db_password: !!process.env.DB_PASSWORD,
            node_env: process.env.NODE_ENV,
        },
        database: "Unknown",
    };

    try {
        const res = await pool.query("SELECT NOW() as now");
        diagnostics.database = "Connected";
        diagnostics.db_time = res.rows[0].now;

        return new Response(JSON.stringify({ status: "ok", diagnostics }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
        });
    } catch (err) {
        diagnostics.database = "Error";
        diagnostics.error = err.message;

        return new Response(JSON.stringify({ status: "error", diagnostics }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
        });
    }
}

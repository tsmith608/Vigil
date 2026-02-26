import { pool } from "@lib/db";

export async function GET() {
    try {
        const start = Date.now();
        const res = await pool.query('SELECT NOW() as time');
        const duration = Date.now() - start;

        return new Response(JSON.stringify({
            status: 'ok',
            message: 'Database connection successful',
            timestamp: res.rows[0].time,
            latency: `${duration}ms`,
            env: {
                DB_HOST: process.env.DB_HOST ? 'Set' : 'Missing',
                DB_USER: process.env.DB_USER ? 'Set' : 'Missing',
                DB_NAME: process.env.DB_NAME ? 'Set' : 'Missing',
                DB_PASSWORD: process.env.DB_PASSWORD ? 'Set' : 'Missing',
                DATABASE_URL: process.env.DATABASE_URL ? 'Set' : 'Missing',
            }
        }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
        });
    } catch (err) {
        return new Response(JSON.stringify({
            status: 'error',
            message: err.message,
            code: err.code,
            details: err.toString(),
            env: {
                DB_HOST: process.env.DB_HOST ? 'Set' : 'Missing',
                DB_USER: process.env.DB_USER ? 'Set' : 'Missing',
                DB_NAME: process.env.DB_NAME ? 'Set' : 'Missing',
                DB_PASSWORD: process.env.DB_PASSWORD ? 'Set' : 'Missing',
                DATABASE_URL: process.env.DATABASE_URL ? 'Set' : 'Missing',
            }
        }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
        });
    }
}

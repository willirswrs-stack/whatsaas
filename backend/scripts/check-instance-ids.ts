
import { Client } from 'pg';

async function checkInstanceIds() {
    const client = new Client({
        host: 'localhost',
        port: 5433,
        user: 'wathsaas',
        password: process.env.DATABASE_PASSWORD,
        database: 'wathsaas',
    });

    try {
        await client.connect();

        console.log('\n--- Todas as Instâncias ---');
        const instances = await client.query(`
            SELECT 
                id, 
                instance_name, 
                status, 
                tenant_id
            FROM instances;
        `);
        console.table(instances.rows);

    } catch (err) {
        console.error('Erro:', err);
    } finally {
        await client.end();
    }
}

checkInstanceIds();

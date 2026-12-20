const { NodeSSH } = require('node-ssh');
const ssh = new NodeSSH();

const config = {
    host: '2.25.159.205',
    username: 'root',
    password: process.env.VPS_SSH_PASSWORD,
    readyTimeout: 60000
};

async function checkInstances() {
    try {
        await ssh.connect(config);
        const cmd = `docker exec whatsaas-postgres psql -U postgres -d wathsaas -c "
            SELECT cc.id, cc.instance_id
            FROM campaign_contacts cc
            JOIN campaigns c ON c.id = cc.campaign_id
            WHERE c.name = 'Troca de número – Batch 1/4'
            ORDER BY cc.created_at ASC
            LIMIT 5"`;
        const res = await ssh.execCommand(cmd);
        console.log(res.stdout || res.stderr);
        process.exit(0);
    } catch (e) {
        console.error(e);
        process.exit(1);
    }
}
checkInstances();

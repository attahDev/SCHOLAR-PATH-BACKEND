import { register } from "../src/auth/service.js";

const [email, password] = process.argv.slice(2);
if (!email || !password) { console.error("Usage: npx tsx scripts/create-admin.ts email password"); process.exit(1); }

let db: any;
if (process.env.DEV_DB) {
  const { PGlite } = await import("@electric-sql/pglite");
  db = new PGlite(process.env.DEV_DB);
  const { migrate } = await import("../src/migrate.js");
  await migrate(db, new URL("../db/migrations", import.meta.url).pathname);
} else {
  const { connect } = await import("../src/pg.js");
  db = connect();
}

const found = (await db.query(`select id from users where lower(email)=lower($1) and deleted_at is null`, [email])).rows[0];
const id = found ? found.id : (await register(db, email, password)).userId;
await db.query(`update users set role='admin' where id=$1`, [id]);
console.log(found ? `${email} already existed and is now an admin. Its password was not changed.` : `${email} created as an admin.`);
process.exit(0);

import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import pg from 'pg';
import { seedStaff } from '../../scripts/fixtures.mjs';

const root=new URL('../../',import.meta.url);
const scripts=path=>readFile(new URL(path,root),'utf8');

/** A fresh database with every migration applied. Uses embedded PostgreSQL unless a disposable server is supplied. */
export async function openDatabase() {
  const url=process.env.CUSTODY_TEST_DATABASE_URL;
  let db;
  if(url){
    if(process.env.CUSTODY_TEST_DISPOSABLE!=='yes')throw new Error('Use a fresh disposable PostgreSQL database and set CUSTODY_TEST_DISPOSABLE=yes.');
    const pool=new pg.Pool({connectionString:url});
    db={exec:text=>pool.query(text),query:(text,args)=>pool.query(text,args),close:()=>pool.end(),
      transaction:async fn=>{
        const client=await pool.connect();
        try{await client.query('begin');const query=client.query.bind(client);const result=await fn({query,exec:query});
          await client.query('commit');return result;}
        catch(e){await client.query('rollback');throw e;}finally{client.release();}
      }};
  }else db=new PGlite({extensions:{pgcrypto}});
  await db.exec(await scripts('scripts/embedded-bootstrap.sql'));
  for(const file of (await readdir(new URL('supabase/migrations/',root))).sort())await db.exec(await scripts('supabase/migrations/'+file));
  await db.exec(await scripts('supabase/seed.sql'));
  await seedStaff(db);
  return db;
}

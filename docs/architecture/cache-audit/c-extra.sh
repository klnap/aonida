#!/usr/bin/env bash
set -eu
a=docs/architecture/cache-audit
case "$1" in
write)
 sed -e "s/'multi','hot'/'multi','ordered','opposite','hot'/" \
 -e "/const table = mode==='multi'/a\          const dual=mode==='ordered'||mode==='opposite', reverse=mode==='opposite'\&\&i%2" \
 -e '/const changed/s/UPDATE "+table+"/UPDATE "+(reverse?"writers":table)+"/' \
 -e "/const changed =/a\              if(dual)await c.query(\x22UPDATE \x22+(reverse?\x22authors\x22:\x22writers\x22)+\x22 SET name=name||'x'\x22+where)" \
 -e "s/===Number(on)/===Number(on)*(['ordered','opposite'].includes(mode)?2:1)/;s/?32:1/?32:['ordered','opposite'].includes(mode)?2:1/" "$a/probe.txt" >"$D/c-write.txt"
 sed '/^import { Client }/d; /const results=await Promise.allSettled/i\      const start=performance.now()
 s/console.log(.opposite.,slot/console.log("opposite",performance.now()-start,slot/' "$a/b-tx.txt" >>"$D/c-write.txt"
 ;;
scale)
 sed -n '1,48p' "$a/b-process.txt" | sed 's/openApp(url,mode,namespace,secret)/openApp(url,mode,namespace,secret,maxConnections)/;s/maxConnections:2/maxConnections/;s/const pids/let calls=0; const pids/;s/if(this.processID)/calls++;if(this.processID)/;s/return {app,run/return {calls:()=>calls,pids,app,run/' >"$D/c-scale.txt"
 cat "$a/c-scale.txt" >>"$D/c-scale.txt";;
l1)
 sed -n "/^import { Client }/,/^},30000)/p" "$a/b-tx.txt" | sed "/const results=await Promise.allSettled/i\      const start=performance.now()" | sed "s/console.log(.opposite.,slot,errors.map(e=>\[e.code,e.where\]))/require('node:fs').writeFileSync(process.env.D+'\/l1.json',JSON.stringify({slot,ms:performance.now()-start,codes:errors.map(e=>e.code)}))/" >"$D/c-l1.txt";;
fault)
 sed -e 's/for(const mode/for(let r=0;r<3;r++)for(const stall of [false,true])for(const mode/' \
 -e '/if(down)/s/socket.destroy()/if(!stall)socket.destroy();else sockets.add(socket)/' \
 -e '/down=true/a\        const start=performance.now()' \
 -e '/down=false$/i\        const elapsed=performance.now()-start' \
 -e '/let down=false/!b' "$a/b-failure.txt" | sed '0,/const elapsed=performance.now()-start/{/const elapsed=performance.now()-start/d;}' | sed 's/results.push({mode,stats/results.push({mode,stall,r,elapsed,recovered:performance.now()-start,stats/g;s/45000/90000/' >"$D/c-fault.txt";;
*) cp "$a/c-$1.txt" "$D/c-$1.txt";;
esac
sed "s|docs/architecture/cache-audit/|$D/|" "$a/probe.sh" | bash -s -- "c-$1"

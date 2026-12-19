"""Run from the evidence directory. CSV preserves unrounded raw files locally."""
import csv,json,math,statistics as st,sys
from collections import defaultdict
def lines(k):
    return [json.loads(s) for s in open(k+'.jsonl')]
def q(a,p):
    return sorted(a)[math.ceil(len(a)*p)-1] if a else 0
groups=defaultdict(list)
def add(k,t,ms,**kw):
    groups[k].append(dict(n=len(t),avg=st.mean(t),p50=q(t,.5),p95=q(t,.95),rate=len(t)*1000/ms if ms else 0,**kw))

for x in lines('core'):
    if 'key' not in x:continue
    k=f"{x['size']}-{x['mode']}-{x['key']}"
    if x['key']=='pool1' and len(groups[k])>x['round']:k+='return'
    d=x['delta']
    add(k,x['times'],x['elapsed'],calls=x['calls'],tx=x['tx'],body=x['bytes'],reject=len(x['rejected']),writes=len(x['writes']),peak=x['peak'],queue=x['waiting'],rss=x["end"]["rss"],acq95=q(x["acq"],.95),cpuMs=(x["cpu"]["user"]+x["cpu"]["system"])/1000,**{a:d.get(a,0) for a in ('hits','misses','fills','coalesced','validations','validationMs','gets','sets','bypasses','evictions','providerErrors')})
for x in lines('edit'):
    if 'times' in x:
        add('edit-'+x['mode']+'-'+x['key'],x['times'],sum(x['times']),calls=x['calls'],pages=x['pages'])
for x in lines('paths'):
    k='sdk-'+str(x['limit']) if 'limit' in x else 'net-%s-%s-%s-%s'%(x['target'],x['delay'],x['mode'],x['key'])
    add(k,x['times'],sum(x['times']),calls=x['calls'],body=x.get('bytes'),lag=q(x.get('lags',[]),.5))
for x in lines('scale'):
    for runs in zip(*(worker['results'] for worker in x['rows'])):
        add('proc-%s-%s-%s'%(x['mode'],x['workers'],x['pool']),sum([r['times'] for r in runs],[]),max(r['end'] for r in runs)-min(r['start'] for r in runs),calls=sum(r['calls'] for r in runs),rss=sum(r['mem']['rss'] for r in runs),cpuMs=sum(r['cpu']['user']+r['cpu']['system'] for r in runs)/1000,hits=sum((r.get('after') or {}).get('hits',0)-(r.get('before') or {}).get('hits',0) for r in runs))
for x in json.load(open('probe.json'))['samples']:
    add('write-%s-%s'%(x['mode'],x['on']),[r[0] for r in x['samples']],x['elapsed'],wal=x['bytes']/len(x['samples']))
for x in json.load(open('failure.json')):
    add('fault-%s-%s'%(x['mode'],x['stall']),[x['elapsed']],0,recovery=x['recovered'])
for x in lines('browser'):
    add('ui-'+x['key'],[x['elapsed']],0,body=x['bytes'],requests=x['count'],api=x['api'],heap=x['heap'])
out=csv.writer(sys.stdout,lineterminator='\n')
cols=list(dict.fromkeys(k for rows in groups.values() for r in rows for k in r))
cols.extend(m+'Cap' for m in ('rss','wal','body','validationMs','acq95'))
out.writerow(['id','rounds','total','min95','max95','minRate','maxRate','cap95','floorRate',*cols])
for k,rows in groups.items():
    def vals(c):return [r[c] for r in rows if r.get(c) is not None]
    p=vals('p95');t=vals('rate')
    cap=max(p)+(max(p)-min(p))
    floor=max(0,min(t)-(max(t)-min(t)))
    for metric in ('rss','wal','body','validationMs','acq95'):
        v=vals(metric)
        if v:
            for row in rows:
                row[metric+'Cap']=math.ceil((2*max(v)-min(v))*100)/100
    out.writerow([k,len(rows),sum(vals('n')),*[round(x,3) if x is not None else '' for x in [min(p),max(p),min(t),max(t),math.ceil(cap*100)/100,math.floor(floor),*[st.median(vals(c)) if vals(c) else None for c in cols]]]])

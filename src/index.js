const CATEGORIES = {
  views: ["viewpoint","観景","attraction","artwork"],
  culture: ["museum","monument","memorial","castle","historic"],
  food: ["restaurant","cafe","food_court","marketplace","bakery"],
  nightlife: ["bar","pub","nightclub","music_venue"],
  nature: ["park","garden","nature_reserve","forest","water"],
  active: ["sports_centre","pitch","stadium","leisure"],
  hidden: ["artwork","attraction","viewpoint","gallery","historic","park"]
};
const OVERPASS = "https://overpass-api.de/api/interpreter";
const json = (data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","access-control-allow-origin":"*"}});
export default {
 async fetch(request,env) {
  const url=new URL(request.url);
  if(request.method==="OPTIONS") return new Response(null,{headers:{"access-control-allow-origin":"*","access-control-allow-methods":"POST,GET,OPTIONS","access-control-allow-headers":"content-type"}});
  if(url.pathname==="/api/health") return json({ok:true,ai_configured:!!env.GROQ_API_KEY || !!env.AI,ai_provider:env.GROQ_API_KEY?"groq":env.AI?"workers-ai":"none"});
  if(url.pathname==="/api/search-plan"&&request.method==="POST") {
   try {
    const body=await request.json();
    const country=String(body.country||"").trim(),city=String(body.city||"").trim(),wishes=String(body.wishes||"").trim();
    if(!country||!city) return json({error:"Укажи страну и город"},400);
    let anchor=city+", "+country;
    const metro=wishes.match(/(?:метро|станци[яи]|near|metro)\s*["«]?([^,.;!?]+)["»]?/i);
    if(metro) anchor=metro[1].trim()+", "+city+", "+country;
    // Геокодирование с резервными провайдерами: Photon -> Nominatim.
    // Сначала пробуем точку из пожелания (например, станцию метро), затем город.
    const candidates=[...new Set([anchor,city+", "+country])];
    let loc=null, geoProvider=null, lastGeoError=null;
    for (const candidate of candidates) {
      try {
        const photon=await fetch("https://photon.komoot.io/api/?limit=1&q="+encodeURIComponent(candidate),{headers:{"accept":"application/json"},signal:AbortSignal.timeout(8000)});
        if(photon.ok){
          const pdata=await photon.json();
          const feature=pdata.features?.[0];
          if(feature?.geometry?.coordinates?.length===2){
            const [plon,plat]=feature.geometry.coordinates;
            loc=[{lat:String(plat),lon:String(plon),name:feature.properties?.name||candidate,display_name:[feature.properties?.name,feature.properties?.city,feature.properties?.state,feature.properties?.country].filter(Boolean).join(", ")}];
            geoProvider="photon";
            break;
          }
        } else lastGeoError="Photon HTTP "+photon.status;
      } catch(e){lastGeoError=String(e.message||e);}
      try {
        const nom=await fetch("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q="+encodeURIComponent(candidate),{headers:{"user-agent":"TripMood/1.0","accept":"application/json"},signal:AbortSignal.timeout(8000)});
        if(nom.ok){
          const ndata=await nom.json();
          if(ndata.length){loc=ndata;geoProvider="nominatim";break;}
        } else lastGeoError="Nominatim HTTP "+nom.status;
      } catch(e){lastGeoError=String(e.message||e);}
    }
    if(!loc?.length)return json({error:"Геокодеры временно недоступны или не нашли адрес. Попробуй ещё раз или укажи только город.",geo_error:lastGeoError},503);
    const lat=Number(loc[0].lat),lon=Number(loc[0].lon),radius=Math.min(10000,Math.max(500,Number(body.radius)||3000));
    let kind=String(body.kind||"hidden"),tags=CATEGORIES[kind]||CATEGORIES.hidden;
    let aiUsed=false,aiError=null;
    if(env.GROQ_API_KEY) try {
      const prompt='Classify travel request into exactly one category: views, culture, food, nightlife, nature, active, hidden. Return JSON only: {"category":"..."}\\nRequest: '+wishes;
      const ai=await fetch("https://api.groq.com/openai/v1/chat/completions",{
        method:"POST",
        headers:{"authorization":"Bearer "+env.GROQ_API_KEY,"content-type":"application/json"},
        body:JSON.stringify({model:"llama-3.3-70b-versatile",messages:[{role:"system",content:"Return only valid JSON."},{role:"user",content:prompt}],temperature:0,max_tokens:80})
      });
      if(!ai.ok) throw Error("Groq API error: "+ai.status);
      const data=await ai.json();
      const raw=data.choices?.[0]?.message?.content||"";
      const cleaned=raw.trim().replaceAll("```json","").replaceAll("```","").trim();
      const parsed=JSON.parse(cleaned);
      if(CATEGORIES[parsed.category]){kind=parsed.category;tags=CATEGORIES[kind];aiUsed=true;}
    } catch(e) { aiError=String(e.message||e).slice(0,180); }
    // Один компактный Overpass-запрос вместо десятков отдельных выражений.
    const tagPattern=tags.join("|");
    const query=`[out:json][timeout:18];(nwr(around:${radius},${lat},${lon})[tourism~"^(${tagPattern})$"];nwr(around:${radius},${lat},${lon})[leisure~"^(${tagPattern})$"];nwr(around:${radius},${lat},${lon})[amenity~"^(${tagPattern})$"];);out center tags 60;`;
    const overpassServers=[
      "https://overpass-api.de/api/interpreter",
      "https://overpass.kumi.systems/api/interpreter",
      "https://overpass.private.coffee/api/interpreter",
      "https://overpass.nchc.org.tw/api/interpreter"
    ];
    let osm=null,overpassErrors=[];
    for(const server of overpassServers){
      try{
        const resp=await fetch(server,{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded","accept":"application/json"},body:"data="+encodeURIComponent(query),signal:AbortSignal.timeout(20000)});
        if(!resp.ok){overpassErrors.push(new URL(server).hostname+" HTTP "+resp.status);continue;}
        const parsed=await resp.json();
        if(!Array.isArray(parsed.elements))throw Error("Некорректный ответ Overpass");
        osm=parsed;break;
      }catch(e){overpassErrors.push(new URL(server).hostname+": "+String(e.message||e).slice(0,90));}
    }
    if(!osm)return json({error:"Все доступные серверы OpenStreetMap сейчас перегружены. Повтори поиск через минуту.",overpass_errors:overpassErrors,geocoder:geoProvider},503);
    const places=(osm.elements||[]).filter(e=>e.tags?.name).map(e=>{const p=e.center||e;const d=distance(lat,lon,p.lat,p.lon);return {name:e.tags.name,category:e.tags.tourism||e.tags.leisure||e.tags.amenity||kind,distance_km:Math.round(d*10)/10,description:e.tags.description||e.tags.wikipedia||"",url:"https://www.openstreetmap.org/"+(e.type==="way"?"way":"node")+"/"+e.id,_d:d};}).sort((a,b)=>a._d-b._d).slice(0,30).map(({_d,...p})=>p);
    return json({ok:true,category:kind,ai_used:aiUsed,ai_error:aiError,geocoder:geoProvider,center:{lat,lon,label:loc[0].display_name},message:`Поиск рядом с точкой: ${loc[0].name||anchor}`,places});
   } catch(e){return json({error:e.message||"Внутренняя ошибка сервера"},200);}
  }
  if(url.pathname==="/api/chat") return json({error:"Чат временно отключён. Основной поиск мест доступен."},503);
  return env.ASSETS.fetch(request);
 }
};
function distance(a,b,c,d){const r=Math.PI/180,dl=(c-a)*r,dn=(d-b)*r,x=Math.sin(dl/2)**2+Math.cos(a*r)*Math.cos(c*r)*Math.sin(dn/2)**2;return 6371*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x));}
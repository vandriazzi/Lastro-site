/* ============================================================
   LASTRO — service worker
   Dois papéis, e só estes dois:
     1. tornar o app instalável (o Chrome exige um SW com fetch);
     2. deixar o app abrir sem internet.
   O que ele NUNCA faz: tocar em dados. Todo dado do Lastro vive
   no IndexedDB, que o service worker não lê nem escreve. Aqui só
   passa a casca do app (HTML, manifest, ícones).
   ============================================================ */

/* Mudar VERSAO só é preciso quando o próprio jeito de guardar muda:
   o activate apaga os caches de nome diferente. Publicar versão nova
   do app não exige mexer aqui. */
const VERSAO = "lastro-v2";
const CASCA = [
  "./",
  "./index.html",
  "./manifest.json",
  "./icon-192.png",
  "./icon-512.png"
];

/* ---- instalação: guarda a casca ---------------------------- */
self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(VERSAO)
      .then((c) => c.addAll(CASCA))
      /* se um item falhar (rede instável no primeiro acesso), não
         aborta a instalação: o fetch abaixo recupera depois. */
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

/* ---- ativação: apaga caches de versões antigas -------------- */
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith("lastro-") && k !== VERSAO).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* ---- busca --------------------------------------------------
   A PÁGINA (abrir o app) vem da rede primeiro: com internet, abre
   sempre a versão publicada. O cache só responde quando não há
   rede, ou quando a rede demora mais que REDE_PACIENCIA — aí abre
   do cache e a resposta da rede, quando chegar, regrava o cache.
   Antes a página também saía do cache primeiro, e a versão nova
   só aparecia uma ou duas aberturas depois de publicada.
   O resto (manifest, ícones) continua cache primeiro, com a rede
   regravando em segundo plano: muda pouco e não vale esperar.
   ------------------------------------------------------------- */
const REDE_PACIENCIA = 4000;   // ms

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // nada de terceiros

  e.respondWith(req.mode === "navigate" ? redePrimeiro(req) : cachePrimeiro(req));
});

/* só guarda resposta inteira e da própria origem; resposta que veio
   de redirecionamento o navegador recusa entregar a uma navegação */
function guardavel(resp) {
  return !!resp && resp.status === 200 && resp.type === "basic" && !resp.redirected;
}

async function redePrimeiro(req) {
  const cache = await caches.open(VERSAO);
  const daRede = fetch(req).then((resp) => {
    if (guardavel(resp)) return cache.put(req, resp.clone()).then(() => resp);
    return resp;
  });
  daRede.catch(() => {});   // se o cache já respondeu, a falha da rede não importa
  const cacheado = () => cache.match(req, { ignoreSearch: true })
    .then((c) => c || cache.match("./"));
  /* a rede vence se chegar a tempo; sem rede, ou devagar demais,
     vale o cache — e, sem cache nenhum, espera a rede até o fim */
  const paciencia = new Promise((ok) => setTimeout(ok, REDE_PACIENCIA, "devagar"));
  try {
    const vencedor = await Promise.race([daRede, paciencia]);
    if (vencedor !== "devagar") return vencedor;
    return (await cacheado()) || (await daRede);
  } catch (_) {
    return cacheado();
  }
}

function cachePrimeiro(req) {
  return caches.open(VERSAO).then((cache) =>
    cache.match(req, { ignoreSearch: true }).then((cacheado) => {
      const daRede = fetch(req)
        .then((resp) => {
          if (guardavel(resp)) cache.put(req, resp.clone());
          return resp;
        })
        .catch(() => cacheado);           // offline: fica com o cache
      return cacheado || daRede;
    })
  );
}

/* ---- conferir se há versão nova -----------------------------
   O app instalado que volta do segundo plano NÃO recarrega a
   página, então nada acima roda. A página pede esta conferência
   ao voltar a ficar visível: a página publicada é comparada com a
   que está guardada (a que a página aberta usou), e, se mudou, a
   aba recebe "lastro:nova-versao" e mostra a barra Recarregar.
   Nunca recarrega sozinho: pode haver importação no meio.
   ------------------------------------------------------------- */
async function conferirVersao(url, cliente) {
  try {
    const cache = await caches.open(VERSAO);
    const antigo = await cache.match(url, { ignoreSearch: true });
    const novo = await fetch(url, { cache: "no-cache" });
    if (!guardavel(novo)) return;
    await cache.put(url, novo.clone());
    if (!antigo || !cliente) return;
    const [a, b] = await Promise.all([antigo.text(), novo.text()]);
    if (a !== b) cliente.postMessage({ tipo: "lastro:nova-versao" });
  } catch (_) { /* conferir é conveniência: sem rede, fica para a próxima */ }
}

self.addEventListener("message", (e) => {
  if (!e.data) return;
  /* permite que a página force a troca de SW */
  if (e.data.tipo === "lastro:assumir") self.skipWaiting();
  if (e.data.tipo === "lastro:conferir" && e.data.url)
    e.waitUntil(conferirVersao(e.data.url, e.source));
});

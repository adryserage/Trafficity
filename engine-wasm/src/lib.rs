//! Noyau de l'affectation : plus court chemin sur les liens (`Router.run`) et report des flux (`loadTree`),
//! portés de `src/engine/graph.ts` et `src/engine/assign.ts`. Même algorithme, mêmes tas et mêmes départages, pour
//! que les charges soient identiques à celles du chemin TypeScript.
//!
//! Toute la mémoire est réservée par `init`. Le côté JS lit et écrit les tableaux par leur adresse (`*_ptr`), sans
//! copie : il doit refaire ses vues si `memory.buffer` change (le tas du plus court chemin peut grandir).

use std::ptr::addr_of_mut;

struct Kernel {
    to: Vec<i32>,
    out_start: Vec<i32>,
    out_links: Vec<i32>,
    move_start: Vec<i32>,
    out_pos: Vec<i32>,
    /// Virages permis, en liste par lien d'entrée : sortie, et index du mouvement (`move_start[entrée] + rang`).
    /// Les demi-tours et les virages interdits n'y sont plus, ce qui évite de les retester à chaque arc relâché.
    tr_start: Vec<u32>,
    tr_next: Vec<u32>,
    tr_move: Vec<u32>,
    /// Nœuds que l'arbre doit atteindre : la recherche s'arrête quand tous le sont.
    target: Vec<u8>,
    n_targets: usize,
    // Arbre du dernier plus court chemin.
    cost: Vec<f64>,
    pred_link: Vec<i32>,
    reach: Vec<f64>,
    link_pred: Vec<i32>,
    order: Vec<i32>,
    done: Vec<u8>,
    settled: usize,
    /// Liens et nœuds touchés par le dernier arbre : seuls eux sont remis à zéro au suivant.
    touched_links: Vec<u32>,
    touched_nodes: Vec<u32>,
    heap_nodes: Vec<i32>,
    heap_keys: Vec<f64>,
    // Coûts de la boucle : deux jeux de coûts par lien (voitures, camions) et les retards par mouvement.
    costs: [Vec<f64>; 2],
    extras: Vec<f64>,
    has_extras: bool,
    // Flux à reporter et charges cumulées.
    node_flow: Vec<f64>,
    link_flow: Vec<f64>,
    through_node_flow: Vec<f64>,
    through_link_flow: Vec<f64>,
    aux: Vec<f64>,
    through_aux: Vec<f64>,
    truck_aux: Vec<f64>,
    move_aux: Vec<f64>,
}

static mut KERNEL: Option<Kernel> = None;

fn kernel() -> &'static mut Kernel {
    // Un seul fil par instance WebAssembly : pas d'accès concurrent.
    unsafe { (*addr_of_mut!(KERNEL)).as_mut().expect("noyau non initialisé") }
}

/// Réserve `bytes` octets pour que JS y copie un tableau (alignés sur 8).
#[no_mangle]
pub extern "C" fn alloc(bytes: usize) -> *mut u8 {
    let mut v: Vec<u64> = Vec::with_capacity(bytes.div_ceil(8).max(1));
    let ptr = v.as_mut_ptr() as *mut u8;
    std::mem::forget(v);
    ptr
}

unsafe fn ints(ptr: *const i32, len: usize) -> Vec<i32> {
    std::slice::from_raw_parts(ptr, len).to_vec()
}

/// Crée le noyau d'un graphe. Les tableaux viennent de `alloc` (liens, sauf `out_start` de `n_nodes + 1` valeurs et
/// `move_start` de `n_links + 1`).
#[no_mangle]
pub unsafe extern "C" fn init(
    n_nodes: usize,
    n_links: usize,
    n_moves: usize,
    from: *const i32,
    to: *const i32,
    slot: *const i32,
    out_start: *const i32,
    out_links: *const i32,
    move_start: *const i32,
    out_pos: *const i32,
    banned: *const f64,
    n_banned: usize,
) {
    let mut banned = std::slice::from_raw_parts(banned, n_banned).to_vec();
    banned.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let out_start = ints(out_start, n_nodes + 1);
    let n_out = out_start[n_nodes] as usize;
    let (from_v, to_v, slot_v) = (ints(from, n_links), ints(to, n_links), ints(slot, n_links));
    let (out_links_v, move_start_v) = (ints(out_links, n_out), ints(move_start, n_links + 1));
    let (mut tr_start, mut tr_next, mut tr_move) = (Vec::with_capacity(n_links + 1), Vec::new(), Vec::new());
    for link in 0..n_links {
        tr_start.push(tr_next.len() as u32);
        let node = to_v[link] as usize;
        let (start, end) = (out_start[node] as usize, out_start[node + 1] as usize);
        for p in start..end {
            let next = out_links_v[p] as usize;
            // Pas de demi-tour sur la même rue, sauf en cul-de-sac.
            if to_v[next] == from_v[link] && slot_v[next] >> 1 == slot_v[link] >> 1 && end - start > 1 {
                continue;
            }
            // En u64 : en wasm32, usize déborderait au-delà de 65 536 liens.
            let key = (link as u64 * n_links as u64 + next as u64) as f64;
            if banned.binary_search_by(|b| b.partial_cmp(&key).unwrap()).is_ok() {
                continue;
            }
            tr_next.push(next as u32);
            tr_move.push((move_start_v[link] as usize + p - start) as u32);
        }
    }
    tr_start.push(tr_next.len() as u32);
    *addr_of_mut!(KERNEL) = Some(Kernel {
        to: to_v,
        out_links: out_links_v,
        move_start: move_start_v,
        out_pos: ints(out_pos, n_links),
        out_start,
        tr_start,
        tr_next,
        tr_move,
        target: vec![0; n_nodes],
        n_targets: 0,
        cost: vec![f64::INFINITY; n_nodes],
        pred_link: vec![-1; n_nodes],
        reach: vec![f64::INFINITY; n_links],
        link_pred: vec![-1; n_links],
        order: vec![0; n_links],
        done: vec![0; n_links],
        settled: 0,
        touched_links: Vec::new(),
        touched_nodes: Vec::new(),
        heap_nodes: Vec::with_capacity(n_links * 2 + 16),
        heap_keys: Vec::with_capacity(n_links * 2 + 16),
        costs: [vec![0.0; n_links], vec![0.0; n_links]],
        extras: vec![0.0; n_moves],
        has_extras: false,
        node_flow: vec![0.0; n_nodes],
        link_flow: vec![0.0; n_links],
        through_node_flow: vec![0.0; n_nodes],
        through_link_flow: vec![0.0; n_links],
        aux: vec![0.0; n_links],
        through_aux: vec![0.0; n_links],
        truck_aux: vec![0.0; n_links],
        move_aux: vec![0.0; n_moves],
    });
}

macro_rules! getters {
    ($($name:ident => $field:ident),* $(,)?) => {
        $(#[no_mangle] pub extern "C" fn $name() -> *mut u8 { kernel().$field.as_mut_ptr() as *mut u8 })*
    };
}
getters! {
    cost_ptr => cost, pred_link_ptr => pred_link, reach_ptr => reach, link_pred_ptr => link_pred, order_ptr => order,
    extras_ptr => extras, node_flow_ptr => node_flow, link_flow_ptr => link_flow,
    through_node_flow_ptr => through_node_flow, through_link_flow_ptr => through_link_flow,
    aux_ptr => aux, through_aux_ptr => through_aux, truck_aux_ptr => truck_aux, move_aux_ptr => move_aux,
}

#[no_mangle]
pub extern "C" fn costs_ptr(which: usize) -> *mut u8 {
    kernel().costs[which].as_mut_ptr() as *mut u8
}

/// Les nœuds à atteindre (`n` valeurs, doublons permis) ; 0 valeur : l'arbre est complet.
#[no_mangle]
pub unsafe extern "C" fn set_targets(nodes: *const i32, n: usize) {
    let k = kernel();
    k.target.fill(0);
    for &node in std::slice::from_raw_parts(nodes, n) {
        k.target[node as usize] = 1;
    }
    k.n_targets = k.target.iter().filter(|&&t| t != 0).count();
}

#[no_mangle]
pub extern "C" fn settled() -> usize {
    kernel().settled
}

/// Dit si les retards par mouvement (`extras`) comptent dans les prochains calculs.
#[no_mangle]
pub extern "C" fn use_extras(on: u32) {
    kernel().has_extras = on != 0;
}

/// Remet à zéro les charges cumulées et les flux.
#[no_mangle]
pub extern "C" fn clear_loads() {
    let k = kernel();
    for v in [&mut k.node_flow, &mut k.through_node_flow] {
        v.fill(0.0);
    }
    for v in [&mut k.link_flow, &mut k.through_link_flow, &mut k.aux, &mut k.through_aux, &mut k.truck_aux, &mut k.move_aux] {
        v.fill(0.0);
    }
}

impl Kernel {
    fn heap_push(&mut self, node: i32, key: f64) {
        self.heap_nodes.push(node);
        self.heap_keys.push(key);
        let mut i = self.heap_nodes.len() - 1;
        while i > 0 {
            let parent = (i - 1) >> 1;
            if self.heap_keys[parent] <= key {
                break;
            }
            self.heap_nodes[i] = self.heap_nodes[parent];
            self.heap_keys[i] = self.heap_keys[parent];
            i = parent;
        }
        self.heap_nodes[i] = node;
        self.heap_keys[i] = key;
    }

    /// Retire le minimum ; renvoie son nœud et sa clé.
    fn heap_pop(&mut self) -> (i32, f64) {
        let top = self.heap_nodes[0];
        let last_key = self.heap_keys[0];
        let node = self.heap_nodes.pop().unwrap();
        let key = self.heap_keys.pop().unwrap();
        let size = self.heap_nodes.len();
        if size > 0 {
            let mut i = 0;
            loop {
                let mut child = 2 * i + 1;
                if child >= size {
                    break;
                }
                if child + 1 < size && self.heap_keys[child + 1] < self.heap_keys[child] {
                    child += 1;
                }
                if self.heap_keys[child] >= key {
                    break;
                }
                self.heap_nodes[i] = self.heap_nodes[child];
                self.heap_keys[i] = self.heap_keys[child];
                i = child;
            }
            self.heap_nodes[i] = node;
            self.heap_keys[i] = key;
        }
        (top, last_key)
    }
}

/// Dijkstra sur les liens depuis `origin`, avec le jeu de coûts `which` : équivalent de `Router.run`.
#[no_mangle]
pub extern "C" fn run_tree(origin: usize, which: usize) {
    let k = kernel();
    for l in std::mem::take(&mut k.touched_links) {
        let l = l as usize;
        k.reach[l] = f64::INFINITY;
        k.link_pred[l] = -1;
        k.done[l] = 0;
    }
    for n in std::mem::take(&mut k.touched_nodes) {
        k.cost[n as usize] = f64::INFINITY;
        k.pred_link[n as usize] = -1;
    }
    k.touched_nodes.push(origin as u32);
    k.cost[origin] = 0.0;
    k.heap_nodes.clear();
    k.heap_keys.clear();
    let costs = std::mem::take(&mut k.costs[which]);
    for p in k.out_start[origin] as usize..k.out_start[origin + 1] as usize {
        let link = k.out_links[p] as usize;
        if costs[link] < k.reach[link] {
            if k.reach[link] == f64::INFINITY {
                k.touched_links.push(link as u32);
            }
            k.reach[link] = costs[link];
            k.heap_push(link as i32, costs[link]);
        }
    }
    let mut settled = 0;
    let mut remaining = if k.n_targets > 0 { k.n_targets - k.target[origin] as usize } else { usize::MAX };
    while !k.heap_nodes.is_empty() {
        let (link, base) = k.heap_pop();
        let link = link as usize;
        if k.done[link] != 0 {
            continue;
        }
        k.done[link] = 1;
        k.order[settled] = link as i32;
        settled += 1;
        let node = k.to[link] as usize;
        if base < k.cost[node] {
            if k.cost[node] == f64::INFINITY {
                k.touched_nodes.push(node as u32);
            }
            k.cost[node] = base;
            k.pred_link[node] = link as i32;
            if k.target[node] != 0 {
                remaining -= 1;
                if remaining == 0 {
                    break;
                }
            }
        }
        for t in k.tr_start[link] as usize..k.tr_start[link + 1] as usize {
            let next = k.tr_next[t] as usize;
            let mut candidate = base + costs[next];
            if k.has_extras {
                candidate += k.extras[k.tr_move[t] as usize];
            }
            if candidate < k.reach[next] {
                if k.reach[next] == f64::INFINITY {
                    k.touched_links.push(next as u32);
                }
                k.reach[next] = candidate;
                k.link_pred[next] = link as i32;
                k.heap_push(next as i32, candidate);
            }
        }
    }
    k.costs[which] = costs;
    k.settled = settled;
}

/// Reporte les flux des destinations vers l'origine le long du dernier arbre : équivalent de `loadTree`.
/// `kind` : 0 voitures de passage, 1 voitures (avec les mouvements), 2 camions.
#[no_mangle]
pub extern "C" fn load_tree(kind: u32) {
    let k = kernel();
    let (node_flow, link_flow, target, moves) = match kind {
        0 => (&mut k.through_node_flow, &mut k.through_link_flow, &mut k.through_aux, Some(&mut k.move_aux)),
        1 => (&mut k.node_flow, &mut k.link_flow, &mut k.aux, Some(&mut k.move_aux)),
        _ => (&mut k.node_flow, &mut k.link_flow, &mut k.truck_aux, None),
    };
    let mut moves = moves;
    for idx in (0..k.settled).rev() {
        let link = k.order[idx] as usize;
        let node = k.to[link] as usize;
        let mut flow = link_flow[link];
        if k.pred_link[node] == link as i32 && node_flow[node] != 0.0 {
            flow += node_flow[node];
            node_flow[node] = 0.0;
        }
        if flow == 0.0 {
            continue;
        }
        link_flow[link] = 0.0;
        target[link] += flow;
        let before = k.link_pred[link];
        if before != -1 {
            let before = before as usize;
            link_flow[before] += flow;
            if let Some(m) = moves.as_deref_mut() {
                m[k.move_start[before] as usize + k.out_pos[link] as usize] += flow;
            }
        }
    }
    node_flow.fill(0.0);
}

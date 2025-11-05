const doc = require("../doc");

function $(id) {
    return document.getElementById(id);
}

let list_element;
let add_button;
let flatten_button;

function render_layers(layers = []) {
    if (!list_element) return;
    list_element.innerHTML = "";
    const ordered_layers = layers.slice().reverse();
    for (const layer of ordered_layers) {
        const row = document.createElement("div");
        row.classList.add("layer-row");
        if (layer.active) row.classList.add("active");
        row.dataset.layerId = layer.id;
        const display_name = (() => {
            if (layer.name) {
                const cleaned = layer.name.replace(/layer/ig, "").trim();
                return cleaned.length ? cleaned : `#${layer.index + 1}`;
            }
            return `#${layer.index + 1}`;
        })();
        const title_name = layer.name && layer.name.trim().length ? layer.name : `Layer ${layer.index + 1}`;
        row.title = layer.active ? `${title_name} (active)` : `Click to activate ${title_name}`;

        const visibility_button = document.createElement("button");
        visibility_button.classList.add("layer-visibility");
        visibility_button.textContent = layer.visible ? "V" : "H";
        visibility_button.title = layer.visible ? "Click to hide layer" : "Click to show layer";
        visibility_button.addEventListener("click", (event) => {
            event.stopPropagation();
            doc.set_layer_visibility(layer.id, !layer.visible);
        });

        const name_span = document.createElement("span");
        name_span.classList.add("layer-name");
        name_span.textContent = display_name;
        name_span.title = "Double-click to rename";
        name_span.addEventListener("dblclick", (event) => {
            event.stopPropagation();
            const new_name = window.prompt("Layer name", layer.name);
            if (new_name !== null) {
                const trimmed = new_name.trim();
                if (trimmed.length) doc.rename_layer(layer.id, trimmed);
            }
        });

        if (layer.active) {
            const active_badge = document.createElement("span");
            active_badge.classList.add("layer-active-indicator");
            active_badge.textContent = "★";
            name_span.appendChild(active_badge);
        }

        const move_up_button = document.createElement("button");
        move_up_button.classList.add("layer-move-up");
        move_up_button.textContent = "▲";
        move_up_button.title = "Move layer up";
        move_up_button.disabled = layer.index === layers.length - 1;
        move_up_button.addEventListener("click", (event) => {
            event.stopPropagation();
            doc.move_layer_up(layer.id);
        });

        const move_down_button = document.createElement("button");
        move_down_button.classList.add("layer-move-down");
        move_down_button.textContent = "▼";
        move_down_button.title = "Move layer down";
        move_down_button.disabled = layer.index === 0;
        move_down_button.addEventListener("click", (event) => {
            event.stopPropagation();
            doc.move_layer_down(layer.id);
        });

        const delete_button = document.createElement("button");
        delete_button.classList.add("layer-delete");
        delete_button.textContent = "X";
        delete_button.title = "Delete layer";
        delete_button.disabled = layers.length <= 1;
        delete_button.addEventListener("click", (event) => {
            event.stopPropagation();
            doc.delete_layer(layer.id);
        });

        row.addEventListener("click", () => doc.set_active_layer(layer.id));

        const header = document.createElement("div");
        header.classList.add("layer-row-header");
        header.appendChild(name_span);

        const order_controls = document.createElement("div");
        order_controls.classList.add("layer-order-controls");
        order_controls.appendChild(move_up_button);
        order_controls.appendChild(move_down_button);

        const duplicate_button = document.createElement("button");
        duplicate_button.classList.add("layer-duplicate");
        duplicate_button.textContent = "⧉";
        duplicate_button.title = "Duplicate layer";
        duplicate_button.addEventListener("click", (event) => {
            event.stopPropagation();
            doc.duplicate_layer(layer.id);
        });

        const action_controls = document.createElement("div");
        action_controls.classList.add("layer-action-controls");
        action_controls.appendChild(visibility_button);
        action_controls.appendChild(duplicate_button);
        action_controls.appendChild(delete_button);

        const controls = document.createElement("div");
        controls.classList.add("layer-controls");
        controls.appendChild(order_controls);
        controls.appendChild(action_controls);

        row.appendChild(header);
        row.appendChild(controls);
        list_element.appendChild(row);
    }
    if (flatten_button) flatten_button.disabled = layers.length <= 1;
}

function init() {
    if (list_element) return;
    list_element = $("layers_list");
    add_button = $("add_layer_button");
    flatten_button = $("flatten_layers_button");
    if (add_button) {
        add_button.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            doc.create_layer();
        });
    }
    if (flatten_button) {
        flatten_button.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (doc.get_layers().length <= 1) return;
            const confirmed = window.confirm("Flatten all visible layers into the active layer? This can be undone.");
            if (confirmed) doc.flatten_layers();
        });
    }
    if (list_element) {
        render_layers(doc.get_layers());
    }
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => init(), {once: true});
} else {
    init();
}

doc.on("layers_changed", (layers) => render_layers(layers));
doc.on("active_layer_changed", () => render_layers(doc.get_layers()));

const doc = require("../doc");

function $(id) {
    return document.getElementById(id);
}

let list_element;
let add_button;

function render_layers(layers = []) {
    if (!list_element) return;
    list_element.innerHTML = "";
    const ordered_layers = layers.slice().reverse();
    for (const layer of ordered_layers) {
        const row = document.createElement("div");
        row.classList.add("layer-row");
        if (layer.active) row.classList.add("active");
        row.dataset.layerId = layer.id;
        row.title = layer.active ? "Active layer" : "Click to set active layer";

        const visibility_button = document.createElement("button");
        visibility_button.classList.add("layer-visibility");
        visibility_button.textContent = layer.visible ? "On" : "Off";
        visibility_button.title = layer.visible ? "Hide layer" : "Show layer";
        visibility_button.addEventListener("click", (event) => {
            event.stopPropagation();
            doc.set_layer_visibility(layer.id, !layer.visible);
        });

        const name_span = document.createElement("span");
        name_span.classList.add("layer-name");
        name_span.textContent = layer.name;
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
            active_badge.textContent = "Editing";
            name_span.appendChild(active_badge);
        }

        const delete_button = document.createElement("button");
        delete_button.classList.add("layer-delete");
        delete_button.textContent = "Del";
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

        const controls = document.createElement("div");
        controls.classList.add("layer-controls");
        controls.appendChild(visibility_button);
        controls.appendChild(delete_button);

        row.appendChild(header);
        row.appendChild(controls);
        list_element.appendChild(row);
    }
}

function init() {
    if (list_element) return;
    list_element = $("layers_list");
    add_button = $("add_layer_button");
    if (add_button) {
        add_button.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            doc.create_layer();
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

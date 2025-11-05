const libtextmode = require("../libtextmode/libtextmode");
const {on, send, send_sync} = require("../senders");
const events = require("events");
const chat = require("./ui/chat");
const path = require("path");
const fs = require("fs");
let doc, render;
let layers = [];
let active_layer_id = null;
let next_layer_id = 1;
const actions =  {CONNECTED: 0, REFUSED: 1, JOIN: 2, LEAVE: 3, CURSOR: 4, SELECTION: 5, RESIZE_SELECTION: 6, OPERATION: 7, HIDE_CURSOR: 8, DRAW: 9, CHAT: 10, STATUS: 11, SAUCE: 12, ICE_COLORS: 13, USE_9PX_FONT: 14, CHANGE_FONT: 15, SET_CANVAS_SIZE: 16, PASTE_AS_SELECTION: 17, ROTATE: 18, FLIP_X: 19, FLIP_Y: 20, SET_BG: 21};
const statuses = {ACTIVE: 0, IDLE: 1, AWAY: 2, WEB: 3};
const modes = {EDITING: 0, SELECTION: 1, OPERATION: 2};
let nick, group;
let connection;
const SIXTEEN_COLORS_API_KEY = "mirebitqv2ualog65ifv2p1a5076soh9";
let retention = "8035200";
const undo_types = {INDIVIDUAL: 0, RESIZE: 1, INSERT_ROW: 2, DELETE_ROW: 3, INSERT_COLUMN: 4, DELETE_COLUMN: 5, SCROLL_CANVAS_UP: 6, SCROLL_CANVAS_DOWN: 7, SCROLL_CANVAS_LEFT: 8, SCROLL_CANVAS_RIGHT: 9, LAYER_REORDER: 10, LAYER_FLATTEN: 11, LAYER_DUPLICATE: 12};
const fsPromises = fs.promises;

function clone_block(block = {code: 32, fg: 7, bg: 0}) {
    return Object.assign({}, block);
}

function is_transparent_block(block) {
    if (!block) return true;
    if (block.transparent === true) return true;
    if (block.transparent === false) return false;
    return block.code === 32 && (block.bg === undefined || block.bg === 0);
}

function get_layer_by_id(id) {
    return layers.find((layer) => layer.id === id) || null;
}

function get_active_layer() {
    return get_layer_by_id(active_layer_id);
}

function ensure_layer_capacity(layer) {
    if (!doc) return;
    const expected_length = doc.columns * doc.rows;
    if (!layer.data || layer.data.length !== expected_length) {
        const new_data = new Array(expected_length);
        for (let i = 0; i < expected_length; i++) {
            new_data[i] = clone_block(layer.data && layer.data[i]);
        }
        layer.data = new_data;
    }
}

function create_layer_from_data(data, name, visible = true) {
    if (!doc) return null;
    const layer = {
        id: next_layer_id++,
        name: name || `Layer ${layers.length + 1}`,
        visible,
        data: new Array(doc.columns * doc.rows)
    };
    for (let i = 0; i < layer.data.length; i++) {
        layer.data[i] = clone_block(data ? data[i] : undefined);
    }
    return layer;
}

function composite_block_at_index(index) {
    let composite = null;
    for (const layer of layers) {
        if (!layer.visible) continue;
        ensure_layer_capacity(layer);
        const block = layer.data[index];
        if (!is_transparent_block(block)) {
            composite = clone_block(block);
        }
    }
    return composite || clone_block();
}

function rebuild_composite() {
    if (!doc) return;
    const total = doc.columns * doc.rows;
    if (!doc.data || doc.data.length !== total) doc.data = new Array(total);
    for (let i = 0; i < total; i++) {
        doc.data[i] = composite_block_at_index(i);
    }
}

function rebuild_composite_at(x, y) {
    if (!doc) return;
    const index = y * doc.columns + x;
    doc.data[index] = composite_block_at_index(index);
    if (render) libtextmode.render_at(render, x, y, doc.data[index], doc.c64_background);
}

function reset_layers_from_doc(existing_doc) {
    doc = existing_doc;
    layers = [];
    active_layer_id = null;
    next_layer_id = 1;
    const base_layer = create_layer_from_data(doc.data, "Layer 1");
    if (base_layer) {
        layers.push(base_layer);
        active_layer_id = base_layer.id;
    }
    rebuild_composite();
}

function clone_block_array(blocks) {
    if (!blocks) return undefined;
    return blocks.map((block) => clone_block(block));
}

function find_layer_payload(layer_id, layer_payloads) {
    if (!layer_payloads) return undefined;
    return layer_payloads.find((entry) => entry.layerId === layer_id);
}

function layer_insert_row(y, layer_payloads) {
    const removed = [];
    for (const layer of layers) {
        ensure_layer_capacity(layer);
        const layer_doc = {columns: doc.columns, rows: doc.rows, data: layer.data};
        const payload = find_layer_payload(layer.id, layer_payloads);
        const removed_blocks = libtextmode.insert_row(layer_doc, y, payload ? payload.blocks : undefined);
        layer.data = layer_doc.data;
        removed.push({layerId: layer.id, blocks: clone_block_array(removed_blocks)});
    }
    rebuild_composite();
    if (render) libtextmode.render_insert_row(doc, y, render);
    return removed;
}

function layer_delete_row(y, layer_payloads) {
    const removed = [];
    for (const layer of layers) {
        ensure_layer_capacity(layer);
        const layer_doc = {columns: doc.columns, rows: doc.rows, data: layer.data};
        const payload = find_layer_payload(layer.id, layer_payloads);
        const removed_blocks = libtextmode.delete_row(layer_doc, y, payload ? payload.blocks : undefined);
        layer.data = layer_doc.data;
        removed.push({layerId: layer.id, blocks: clone_block_array(removed_blocks)});
    }
    rebuild_composite();
    if (render) libtextmode.render_delete_row(doc, y, render);
    return removed;
}

function layer_insert_column(x, layer_payloads) {
    const removed = [];
    for (const layer of layers) {
        ensure_layer_capacity(layer);
        const layer_doc = {columns: doc.columns, rows: doc.rows, data: layer.data};
        const payload = find_layer_payload(layer.id, layer_payloads);
        const removed_blocks = libtextmode.insert_column(layer_doc, x, payload ? payload.blocks : undefined);
        layer.data = layer_doc.data;
        removed.push({layerId: layer.id, blocks: clone_block_array(removed_blocks)});
    }
    rebuild_composite();
    if (render) libtextmode.render_insert_column(doc, x, render);
    return removed;
}

function layer_delete_column(x, layer_payloads) {
    const removed = [];
    for (const layer of layers) {
        ensure_layer_capacity(layer);
        const layer_doc = {columns: doc.columns, rows: doc.rows, data: layer.data};
        const payload = find_layer_payload(layer.id, layer_payloads);
        const removed_blocks = libtextmode.delete_column(layer_doc, x, payload ? payload.blocks : undefined);
        layer.data = layer_doc.data;
        removed.push({layerId: layer.id, blocks: clone_block_array(removed_blocks)});
    }
    rebuild_composite();
    if (render) libtextmode.render_delete_column(doc, x, render);
    return removed;
}

function layer_scroll_canvas_up() {
    for (const layer of layers) {
        ensure_layer_capacity(layer);
        libtextmode.scroll_canvas_up({columns: doc.columns, rows: doc.rows, data: layer.data});
    }
    rebuild_composite();
    if (render) libtextmode.render_scroll_canvas_up(doc, render);
}

function layer_scroll_canvas_down() {
    for (const layer of layers) {
        ensure_layer_capacity(layer);
        libtextmode.scroll_canvas_down({columns: doc.columns, rows: doc.rows, data: layer.data});
    }
    rebuild_composite();
    if (render) libtextmode.render_scroll_canvas_down(doc, render);
}

function layer_scroll_canvas_left() {
    for (const layer of layers) {
        ensure_layer_capacity(layer);
        libtextmode.scroll_canvas_left({columns: doc.columns, rows: doc.rows, data: layer.data});
    }
    rebuild_composite();
    if (render) libtextmode.render_scroll_canvas_left(doc, render);
}

function layer_scroll_canvas_right() {
    for (const layer of layers) {
        ensure_layer_capacity(layer);
        libtextmode.scroll_canvas_right({columns: doc.columns, rows: doc.rows, data: layer.data});
    }
    rebuild_composite();
    if (render) libtextmode.render_scroll_canvas_right(doc, render);
}

function snapshot_layers_state() {
    if (!doc) return null;
    return {
        columns: doc.columns,
        rows: doc.rows,
        activeLayerId: active_layer_id,
        layers: layers.map((layer) => ({
            id: layer.id,
            name: layer.name,
            visible: layer.visible,
            data: layer.data.map((block) => clone_block(block))
        }))
    };
}

function restore_layer_snapshot(snapshot) {
    if (!snapshot) return;
    doc.columns = snapshot.columns;
    doc.rows = snapshot.rows;
    layers = snapshot.layers.map((layer_snapshot) => ({
        id: layer_snapshot.id,
        name: layer_snapshot.name,
        visible: layer_snapshot.visible,
        data: layer_snapshot.data.map((block) => clone_block(block))
    }));
        next_layer_id = layers.length ? layers.reduce((max, layer) => Math.max(max, layer.id), 0) + 1 : 1;
    active_layer_id = snapshot.activeLayerId;
    if (!get_active_layer() && layers.length) active_layer_id = layers[0].id;
    rebuild_composite();
}

function build_layer_filename(base_name, index, extension) {
    if (extension && extension.length) {
        return `${base_name}.layer-${index}${extension}`;
    }
    return `${base_name}.layer-${index}`;
}

async function save_layers_manifest(base_file, {save_without_sauce = false} = {}) {
    if (!base_file || !layers.length) return;
    const directory = path.dirname(base_file);
    const extension = path.extname(base_file);
    const base_name = path.basename(base_file, extension);
    const manifest = {
        version: 1,
        activeLayerId: active_layer_id,
        layers: []
    };
    for (let index = 0; index < layers.length; index++) {
        const layer = layers[index];
        const layer_filename = build_layer_filename(base_name, index + 1, extension);
        manifest.layers.push({
            id: layer.id,
            name: layer.name,
            visible: layer.visible,
            file: layer_filename
        });
        const layer_doc = {...doc, data: layer.data.map((block) => clone_block(block))};
        await libtextmode.write_file(layer_doc, path.join(directory, layer_filename), {save_without_sauce});
    }
    const manifest_path = path.join(directory, `${base_name}.moebius.json`);
    await fsPromises.writeFile(manifest_path, JSON.stringify(manifest, null, 2), "utf8");
}

async function load_layers_manifest(base_file) {
    const directory = path.dirname(base_file);
    const extension = path.extname(base_file);
    const base_name = path.basename(base_file, extension);
    const manifest_path = path.join(directory, `${base_name}.moebius.json`);
    try {
        const manifest_content = await fsPromises.readFile(manifest_path, "utf8");
        const manifest = JSON.parse(manifest_content);
        if (!manifest.layers || !manifest.layers.length) return null;
        const layer_entries = [];
        for (let index = 0; index < manifest.layers.length; index++) {
            const entry = manifest.layers[index];
            const layer_filename = entry.file || build_layer_filename(base_name, index + 1, extension);
            const layer_path = path.join(directory, layer_filename);
            const layer_doc = await libtextmode.read_file(layer_path);
            layer_entries.push({entry, doc: layer_doc});
        }
        const base_doc_source = layer_entries[0].doc;
        const base_doc = {...base_doc_source, data: base_doc_source.data.map((block) => clone_block(block))};
        const loaded_layers = layer_entries.map(({entry, doc}, index) => ({
            id: (entry.id != null) ? entry.id : index + 1,
            name: entry.name || `Layer ${index + 1}`,
            visible: entry.visible !== false,
            data: doc.data.map((block) => clone_block(block))
        }));
        return {
            baseDoc: base_doc,
            layers: loaded_layers,
            activeLayerId: manifest.activeLayerId
        };
    } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
    }
}

function resize_layers(columns, rows) {
    const previous_columns = doc.columns;
    const previous_rows = doc.rows;
    for (const layer of layers) {
        const layer_doc = {columns: previous_columns, rows: previous_rows, data: layer.data};
        libtextmode.resize_canvas(layer_doc, columns, rows);
        layer.data = layer_doc.data;
    }
    doc.columns = columns;
    doc.rows = rows;
    rebuild_composite();
}

function apply_remote_draw(x, y, block) {
    if (!layers.length) return;
    const target_layer = layers[0];
    ensure_layer_capacity(target_layer);
    const index = y * doc.columns + x;
    target_layer.data[index] = clone_block(block);
    rebuild_composite_at(x, y);
    send("document_changed");
}


on("nick", (event, value) => nick = value);
on("group", (event, value) => group = value);
on("retention", (event, value) => retention = value);

class NetworkCursor {
    draw() {
        const {font} = render;
        this.ctx.globalCompositeOperation = "source-over";
        this.ctx.drawImage(render.ice_color_collection[Math.floor(this.y / render.maximum_rows)], this.x * font.width, (this.y % render.maximum_rows) * font.height, font.width, font.height, 0, 0, font.width, font.height);
        this.ctx.globalCompositeOperation = "difference";
        font.draw_cursor(this.ctx, 0, font.height - 2);
        this.ctx.clearRect(0, 0, this.canvas.width, font.height - 2);
    }

    reorientate_selection() {
        const [sx, dx] = (this.selection.dx < this.selection.sx) ? [this.selection.dx, this.selection.sx] : [this.selection.sx, this.selection.dx];
        const [sy, dy] = (this.selection.dy < this.selection.sy) ? [this.selection.dy, this.selection.sy] : [this.selection.sy, this.selection.dy];
        return {sx, sy, dx, dy};
    }

    move_to(x, y) {
        if (this.hidden) this.show();
        this.x = x;
        this.y = y;
        switch (this.mode) {
            case modes.EDITING:
                this.canvas.style.left = `${x * render.font.width}px`;
                this.canvas.style.top = `${y * render.font.height}px`;
                this.draw();
                break;
            case modes.SELECTION:
                this.selection.dx = x;
                this.selection.dy = y;
                const {sx, sy, dx, dy} = this.reorientate_selection();
                this.canvas.style.left = `${sx * render.font.width}px`;
                this.canvas.style.top = `${sy * render.font.height}px`;
                this.canvas.style.width = `${(dx - sx + 1) * render.font.width}px`;
                this.canvas.style.height = `${(dy - sy + 1) * render.font.height}px`;
                break;
            case modes.OPERATION:
                this.canvas.style.left = `${x * render.font.width}px`;
                this.canvas.style.top = `${y * render.font.height}px`;
                break;
        }
    }

    resize_cursor() {
        if (this.mode == modes.OPERATION) {
            this.set_operation_mode(this.operation_blocks);
        } else {
            this.draw();
        }
    }

    constructor() {
        this.mode = modes.EDITING;
        this.canvas = document.createElement("canvas");
        if (render) {
            this.canvas.width = render.font.width;
            this.canvas.height = render.font.height;
        }
        this.canvas.classList.add("ghosted");
        this.ctx = this.canvas.getContext("2d");
        this.x = 0;
        this.y = 0;
        this.selection = {sx: 0, sy: 0, dx: 0, dy: 0};
        this.hidden = true;
    }

    start_editing_mode() {
        this.canvas.classList.remove("selection");
        this.mode = modes.EDITING;
        this.canvas.width = render.font.width;
        this.canvas.height = render.font.height;
        this.canvas.style.width = `${this.canvas.width}px`;
        this.canvas.style.height = `${this.canvas.height}px`;
    }

    start_selection_mode() {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.selection = {sx: this.x, sy: this.y, dx: 0, dy: 0};
        this.canvas.classList.add("selection");
        this.mode = modes.SELECTION;
    }

    set_operation_mode(blocks) {
        if (this.mode != modes.SELECTION) this.canvas.classList.add("selection");
        this.canvas.width = blocks.columns * render.font.width;
        this.canvas.height = blocks.rows * render.font.height;
        this.canvas.style.width = `${this.canvas.width}px`;
        this.canvas.style.height = `${this.canvas.height}px`;
        this.ctx.drawImage(libtextmode.render_blocks(blocks, render.font, doc.c64_background), 0, 0);
        this.operation_blocks = blocks;
        this.mode = modes.OPERATION;
    }

    start_operation_mode() {
        const {sx, sy, dx, dy} = this.reorientate_selection();
        this.set_operation_mode(libtextmode.get_blocks(doc, sx, sy, dx, dy));
    }

    paste_as_selection(blocks) {
        this.set_operation_mode(blocks);
    }

    show() {
        document.getElementById("editing_layer").appendChild(this.canvas);
        this.hidden = false;
        this.draw();
    }

    hide() {
        if (!this.hidden) {
            document.getElementById("editing_layer").removeChild(this.canvas);
            this.hidden = true;
        }
    }

    flip_x() {
        libtextmode.flip_x(this.operation_blocks);
        this.set_operation_mode(this.operation_blocks);
    }

    flip_y() {
        libtextmode.flip_y(this.operation_blocks);
        this.set_operation_mode(this.operation_blocks);
    }

    rotate() {
        libtextmode.rotate(this.operation_blocks);
        this.set_operation_mode(this.operation_blocks);
    }
}

class Connection extends events.EventEmitter {
    set_status(status) {
        if (this.status != status) {
            this.status = status;
            this.ws.send(JSON.stringify({type: actions.STATUS, data: {id: this.id, status}}));
        }
    }

    stop_away_timers() {
        if (this.idle_timer) clearTimeout(this.idle_timer);
        if (this.away_timer) clearTimeout(this.away_timer);
    }

    start_away_timers() {
        this.stop_away_timers();
        this.idle_timer = setTimeout(() => {
            this.set_status(statuses.IDLE);
            this.away_timer = setTimeout(() => this.set_status(statuses.AWAY), 4 * 60 * 1000);
        }, 1 * 60 * 1000);
    }

    send(type, data ={}) {
        data.id = this.id;
        this.ws.send(JSON.stringify({type, data}));
        if (!this.web && type != actions.CONNECTED) {
            this.set_status(statuses.ACTIVE);
            this.start_away_timers();
        }
    }

    open(pass) {
        this.ws.send(JSON.stringify({type: actions.CONNECTED, data: {nick, group, pass}}));
    }

    disconnected()  {
        this.stop_away_timers();
        this.connected = false;
        for (const id of Object.keys(this.users)) this.leave(id, false);
        this.emit("disconnected");
    }

    join(id, nick, group, status, show_join = true) {
        if (id == this.id || nick == undefined) {
            this.users[id] = {nick, group, status};
        } else {
            this.users[id] = {nick, group, status, cursor: new NetworkCursor()};
        }
        chat.join(id, nick, group, status, show_join);
    }

    leave(id, show_leave = true) {
        const user = this.users[id];
        if (user) {
            if (user.cursor) user.cursor.hide();
            chat.leave(id, show_leave);
            delete this.users[id];
        }
    }

    message(message) {
        const {type, data} = message;
        if (!this.ready) {
            if (type == actions.CONNECTED) {
                this.connected = true;
                this.id = data.id;
                this.status = data.status;
                this.users = {};
                chat.welcome(data.doc.comments, data.chat_history);
                for (const user of data.users) this.join(user.id, user.nick, user.group, user.status, false);
                this.join(data.id, nick, group, data.status);
                this.ready = true;
                this.emit("connected", libtextmode.uncompress(data.doc));
                for (const message of this.queued_messages) this.message(message);
                chat.show();
                this.ws.addEventListener("close", () => this.disconnected());
            } else if (type == actions.REFUSED) {
                this.emit("refused");
            } else {
                this.queued_messages.push(message);
            }
        } else {
            const user = this.users[data.id];
            switch (type) {
                case actions.JOIN:
                    this.join(data.id, data.nick, data.group, data.status);
                    break;
                case actions.LEAVE:
                    this.leave(data.id);
                    break;
                case actions.CURSOR:
                    if (user && user.cursor) {
                        if (user.cursor.mode != modes.EDITING) user.cursor.start_editing_mode();
                        user.cursor.move_to(data.x, data.y);
                    }
                    break;
                case actions.SELECTION:
                    if (user && user.cursor) {
                        if (user.cursor.mode != modes.SELECTION) user.cursor.start_selection_mode();
                        user.cursor.move_to(data.x, data.y);
                    }
                    break;
                case actions.OPERATION:
                    if (user && user.cursor) {
                        if (user.cursor.mode != modes.OPERATION) user.cursor.start_operation_mode();
                        user.cursor.move_to(data.x, data.y);
                    }
                    break;
                case actions.HIDE_CURSOR:
                    if (user && user.cursor) user.cursor.hide();
                    break;
                case actions.DRAW:
                    apply_remote_draw(data.x, data.y, data.block);
                    if (user) this.users[data.id].last_row = data.y;
                    break;
                case actions.CHAT:
                    if (user) chat.chat(data.id, data.nick, data.group, data.text, data.time);
                    break;
                case actions.STATUS:
                    if (user) chat.status(data.id, data.status);
                    break;
                case actions.SAUCE:
                    this.emit("sauce", data.title, data.group, data.author, data.comments);
                    chat.sauce(data.id);
                    break;
                case actions.ICE_COLORS:
                    this.emit("ice_colors", data.value);
                    chat.ice_colors(data.id, data.value);
                    break;
                case actions.USE_9PX_FONT:
                    this.emit("use_9px_font", data.value);
                    chat.use_9px_font(data.id, data.value);
                    break;
                case actions.CHANGE_FONT:
                    this.emit("change_font", data.font_name);
                    chat.change_font(data.id, data.font_name);
                    break;
                case actions.SET_CANVAS_SIZE:
                    this.emit("set_canvas_size", data.columns, data.rows);
                    chat.set_canvas_size(data.id, data.columns, data.rows);
                    break;
                case actions.PASTE_AS_SELECTION:
                    if (user && user.cursor) user.cursor.paste_as_selection(data.blocks);
                    break;
                case actions.ROTATE:
                    if (user && user.cursor) user.cursor.rotate();
                    break;
                case actions.FLIP_X:
                    if (user && user.cursor) user.cursor.flip_x();
                    break;
                case actions.FLIP_Y:
                    if (user && user.cursor) user.cursor.flip_y();
                    break;
                case actions.SET_BG:
                    this.emit("set_bg", data.value);
                    break;
            }
        }
    }

    cursor(x, y) {this.send(actions.CURSOR, {x, y});}
    selection(x, y) {this.send(actions.SELECTION, {x, y});}
    operation(x, y) {this.send(actions.OPERATION, {x, y});}
    hide_cursor() {this.send(actions.HIDE_CURSOR);}
    draw(x, y, block) {this.send(actions.DRAW, {x, y, block});}
    sauce(title, author, group, comments) {this.send(actions.SAUCE, {title, author, group, comments});}
    ice_colors(value) {this.send(actions.ICE_COLORS, {value});}
    use_9px_font(value) {this.send(actions.USE_9PX_FONT, {value});}
    change_font(font_name) {this.send(actions.CHANGE_FONT, {font_name});}
    set_canvas_size(columns, rows) {this.send(actions.SET_CANVAS_SIZE, {columns, rows});}
    paste_as_selection(blocks) {this.send(actions.PASTE_AS_SELECTION, {blocks});}
    rotate() {this.send(actions.ROTATE);}
    flip_x() {this.send(actions.FLIP_X);}
    flip_y() {this.send(actions.FLIP_Y);}
    chat(text) {
        this.send(actions.CHAT, {nick, group, text});
        chat.chat(this.id, nick, group, text, Date.now());
    }
    resize_cursors() {
        for (const id of Object.keys(this.users)) {
            if (this.users[id].cursor) this.users[id].cursor.resize_cursor();
        }
    }
    set_bg(value) {this.send(actions.SET_BG, {value});}

    constructor(server, pass, web = false) {
        super();
        chat.removeAllListeners("goto_user");
        this.connected = false;
        this.server = server;
        this.pass = pass;
        chat.on("goto_user", (id) => {
            if (id == this.id) {
                this.emit("goto_self");
            } else if (this.users[id] && this.users[id].last_row) {
                this.emit("goto_row", this.users[id].last_row);
            }
        });
        try {
            const {groups} = (/(?<host>[^\/:]+):?(?<port>[\d]*)\/?(?<path>[^\/]*)\/?/).exec(server);
            this.host = groups.host;
            this.port = groups.port;
            this.path = groups.path;;
            if (!this.port) this.port = 8000;
            this.web = web;
            this.queued_messages = [];
            this.ready = false;
            this.ws = new WebSocket(`ws://${encodeURI(groups.host)}:${this.port}/${encodeURI(groups.path)}`);
            this.ws.addEventListener("open", () => this.open(pass));
            this.ws.addEventListener("error", () => this.emit("unable_to_connect"));
            this.ws.addEventListener("message", (resp) => this.message(JSON.parse(resp.data)));
        } catch (err) {
            this.emit("unable_to_connect");
        }
    }
}

class UndoHistory extends events.EventEmitter {
    constructor(doc_ref) {
        super();
        this.doc_ref = doc_ref;
        on("undo", (event) => this.undo());
        on("redo", (event) => this.redo());
        this.undo_buffer = [];
        this.redo_buffer = [];
    }

    has_latest_undo_got_this_block(layer_id, x, y) {
        if (!this.undo_buffer.length) return false;
        const latest = this.undo_buffer[this.undo_buffer.length - 1];
        if (!latest || !latest.data) return false;
        for (const undo of latest.data) {
            if (undo.layerId === layer_id && undo.x === x && undo.y === y) return true;
        }
        return false;
    }

    reset_redos() {
        this.redo_buffer = [];
        send("disable_redo");
    }

    reset_undos() {
        this.undo_buffer = [];
        send("disable_undo");
        this.reset_redos();
    }

    start_chunk(type = undo_types.INDIVIDUAL, data = []) {
        this.reset_redos();
        this.undo_buffer.push({type, data});
        send("enable_undo");
        if (!connection) send("document_changed");
    }

    push_resize() {
        this.start_chunk(undo_types.RESIZE, snapshot_layers_state());
    }

    undo_individual(undos) {
        const redos = [];
        for (let undo_i = undos.length - 1; undo_i >= 0; undo_i--) {
            const undo = undos[undo_i];
            const layer = get_layer_by_id(undo.layerId);
            if (!layer) continue;
            ensure_layer_capacity(layer);
            const index = doc.columns * undo.y + undo.x;
            const current_block = clone_block(layer.data[index]);
            const redo_entry = {layerId: undo.layerId, x: undo.x, y: undo.y, block: current_block};
            if (undo.cursor) redo_entry.cursor = Object.assign({}, undo.cursor);
            redos.push(redo_entry);
            layer.data[index] = clone_block(undo.block);
            rebuild_composite_at(undo.x, undo.y);
            if (connection) connection.draw(undo.x, undo.y, doc.data[index]);
            if (undo.cursor) this.emit("move_to", undo.cursor.prev_x, undo.cursor.prev_y);
        }
        this.redo_buffer.push({type: undo_types.INDIVIDUAL, data: redos});
    }

    redo_individual(redos) {
        const undos = [];
        for (let redo_i = redos.length - 1; redo_i >= 0; redo_i--) {
            const redo = redos[redo_i];
            const layer = get_layer_by_id(redo.layerId);
            if (!layer) continue;
            ensure_layer_capacity(layer);
            const index = doc.columns * redo.y + redo.x;
            const current_block = clone_block(layer.data[index]);
            const undo_entry = {layerId: redo.layerId, x: redo.x, y: redo.y, block: current_block};
            if (redo.cursor) undo_entry.cursor = Object.assign({}, redo.cursor);
            undos.push(undo_entry);
            layer.data[index] = clone_block(redo.block);
            rebuild_composite_at(redo.x, redo.y);
            if (connection) connection.draw(redo.x, redo.y, doc.data[index]);
            if (redo.cursor) this.emit("move_to", redo.cursor.post_x, redo.cursor.post_y);
        }
        this.undo_buffer.push({type: undo_types.INDIVIDUAL, data: undos});
    }

    undo_resize(snapshot) {
        this.redo_buffer.push({type: undo_types.RESIZE, data: snapshot_layers_state()});
        restore_layer_snapshot(snapshot);
        this.emit("resize");
    }

    redo_resize(snapshot) {
        this.undo_buffer.push({type: undo_types.RESIZE, data: snapshot_layers_state()});
        restore_layer_snapshot(snapshot);
        this.emit("resize");
    }

    push_insert_row(y, layer_data) {
        this.start_chunk(undo_types.INSERT_ROW, {y, layers: layer_data});
    }

    push_delete_row(y, layer_data) {
        this.start_chunk(undo_types.DELETE_ROW, {y, layers: layer_data});
    }

    push_insert_column(x, layer_data) {
        this.start_chunk(undo_types.INSERT_COLUMN, {x, layers: layer_data});
    }

    push_delete_column(x, layer_data) {
        this.start_chunk(undo_types.DELETE_COLUMN, {x, layers: layer_data});
    }

    push_scroll_canvas_up() {
        this.start_chunk(undo_types.SCROLL_CANVAS_UP);
    }

    push_scroll_canvas_down() {
        this.start_chunk(undo_types.SCROLL_CANVAS_DOWN);
    }

    push_scroll_canvas_left() {
        this.start_chunk(undo_types.SCROLL_CANVAS_LEFT);
    }

    push_scroll_canvas_right() {
        this.start_chunk(undo_types.SCROLL_CANVAS_RIGHT);
    }

    undo_insert_row(data) {
        const redo_layers = layer_delete_row(data.y, data.layers);
        this.redo_buffer.push({type: undo_types.DELETE_ROW, data: {y: data.y, layers: redo_layers}});
    }

    undo_delete_row(data) {
        const redo_layers = layer_insert_row(data.y, data.layers);
        this.redo_buffer.push({type: undo_types.INSERT_ROW, data: {y: data.y, layers: redo_layers}});
    }

    undo_insert_column(data) {
        const redo_layers = layer_delete_column(data.x, data.layers);
        this.redo_buffer.push({type: undo_types.DELETE_COLUMN, data: {x: data.x, layers: redo_layers}});
    }

    undo_delete_column(data) {
        const redo_layers = layer_insert_column(data.x, data.layers);
        this.redo_buffer.push({type: undo_types.INSERT_COLUMN, data: {x: data.x, layers: redo_layers}});
    }

    undo_scroll_canvas_up() {
        layer_scroll_canvas_down();
        this.redo_buffer.push({type: undo_types.SCROLL_CANVAS_DOWN, data: []});
    }

    undo_scroll_canvas_down() {
        layer_scroll_canvas_up();
        this.redo_buffer.push({type: undo_types.SCROLL_CANVAS_UP, data: []});
    }

    undo_scroll_canvas_left() {
        layer_scroll_canvas_right();
        this.redo_buffer.push({type: undo_types.SCROLL_CANVAS_RIGHT, data: []});
    }

    undo_scroll_canvas_right() {
        layer_scroll_canvas_left();
        this.redo_buffer.push({type: undo_types.SCROLL_CANVAS_LEFT, data: []});
    }

    redo_scroll_canvas_up() {
        layer_scroll_canvas_down();
        this.undo_buffer.push({type: undo_types.SCROLL_CANVAS_DOWN, data: []});
    }

    redo_scroll_canvas_down() {
        layer_scroll_canvas_up();
        this.undo_buffer.push({type: undo_types.SCROLL_CANVAS_UP, data: []});
    }

    redo_scroll_canvas_left() {
        layer_scroll_canvas_right();
        this.undo_buffer.push({type: undo_types.SCROLL_CANVAS_RIGHT, data: []});
    }

    redo_scroll_canvas_right() {
        layer_scroll_canvas_left();
        this.undo_buffer.push({type: undo_types.SCROLL_CANVAS_LEFT, data: []});
    }

    redo_insert_row(data) {
        const undo_layers = layer_delete_row(data.y, data.layers);
        this.undo_buffer.push({type: undo_types.DELETE_ROW, data: {y: data.y, layers: undo_layers}});
    }

    redo_delete_row(data) {
        const undo_layers = layer_insert_row(data.y, data.layers);
        this.undo_buffer.push({type: undo_types.INSERT_ROW, data: {y: data.y, layers: undo_layers}});
    }

    redo_insert_column(data) {
        const undo_layers = layer_delete_column(data.x, data.layers);
        this.undo_buffer.push({type: undo_types.DELETE_COLUMN, data: {x: data.x, layers: undo_layers}});
    }

    redo_delete_column(data) {
        const undo_layers = layer_insert_column(data.x, data.layers);
        this.undo_buffer.push({type: undo_types.INSERT_COLUMN, data: {x: data.x, layers: undo_layers}});
    }

    undo_layer_operation(type, snapshot) {
        if (!snapshot) return;
        const redo_snapshot = snapshot_layers_state();
        this.doc_ref.apply_layer_snapshot(snapshot);
        this.redo_buffer.push({type, data: redo_snapshot});
    }

    redo_layer_operation(type, snapshot) {
        if (!snapshot) return;
        const undo_snapshot = snapshot_layers_state();
        this.doc_ref.apply_layer_snapshot(snapshot);
        this.undo_buffer.push({type, data: undo_snapshot});
    }

    undo_layer_reorder(snapshot) {
        this.undo_layer_operation(undo_types.LAYER_REORDER, snapshot);
    }

    redo_layer_reorder(snapshot) {
        this.redo_layer_operation(undo_types.LAYER_REORDER, snapshot);
    }

    undo_layer_flatten(snapshot) {
        this.undo_layer_operation(undo_types.LAYER_FLATTEN, snapshot);
    }

    redo_layer_flatten(snapshot) {
        this.redo_layer_operation(undo_types.LAYER_FLATTEN, snapshot);
    }

    undo_layer_duplicate(snapshot) {
        this.undo_layer_operation(undo_types.LAYER_DUPLICATE, snapshot);
    }

    redo_layer_duplicate(snapshot) {
        this.redo_layer_operation(undo_types.LAYER_DUPLICATE, snapshot);
    }

    undo() {
        if (this.undo_buffer.length) {
            const undo = this.undo_buffer.pop();
            switch(undo.type) {
                case undo_types.INDIVIDUAL: this.undo_individual(undo.data); break;
                case undo_types.RESIZE: this.undo_resize(undo.data); break;
                case undo_types.INSERT_ROW: this.undo_insert_row(undo.data); break;
                case undo_types.DELETE_ROW: this.undo_delete_row(undo.data); break;
                case undo_types.INSERT_COLUMN: this.undo_insert_column(undo.data); break;
                case undo_types.DELETE_COLUMN: this.undo_delete_column(undo.data); break;
                case undo_types.SCROLL_CANVAS_UP: this.undo_scroll_canvas_up(); break;
                case undo_types.SCROLL_CANVAS_DOWN: this.undo_scroll_canvas_down(); break;
                case undo_types.SCROLL_CANVAS_LEFT: this.undo_scroll_canvas_left(); break;
                case undo_types.SCROLL_CANVAS_RIGHT: this.undo_scroll_canvas_right(); break;
                case undo_types.LAYER_REORDER: this.undo_layer_reorder(undo.data); break;
                case undo_types.LAYER_FLATTEN: this.undo_layer_flatten(undo.data); break;
                case undo_types.LAYER_DUPLICATE: this.undo_layer_duplicate(undo.data); break;
            }
            send("enable_redo");
            if (this.undo_buffer.length == 0) send("disable_undo");
        }
    }

    redo() {
        if (this.redo_buffer.length) {
            const redo = this.redo_buffer.pop();
            switch(redo.type) {
                case undo_types.INDIVIDUAL: this.redo_individual(redo.data); break;
                case undo_types.RESIZE: this.redo_resize(redo.data); break;
                case undo_types.INSERT_ROW: this.redo_insert_row(redo.data); break;
                case undo_types.DELETE_ROW: this.redo_delete_row(redo.data); break;
                case undo_types.INSERT_COLUMN: this.redo_insert_column(redo.data); break;
                case undo_types.DELETE_COLUMN: this.redo_delete_column(redo.data); break;
                case undo_types.SCROLL_CANVAS_UP: this.redo_scroll_canvas_up(); break;
                case undo_types.SCROLL_CANVAS_DOWN: this.redo_scroll_canvas_down(); break;
                case undo_types.SCROLL_CANVAS_LEFT: this.redo_scroll_canvas_left(); break;
                case undo_types.SCROLL_CANVAS_RIGHT: this.redo_scroll_canvas_right(); break;
                case undo_types.LAYER_REORDER: this.redo_layer_reorder(redo.data); break;
                case undo_types.LAYER_FLATTEN: this.redo_layer_flatten(redo.data); break;
                case undo_types.LAYER_DUPLICATE: this.redo_layer_duplicate(redo.data); break;
            }
            send("enable_undo");
            if (this.redo_buffer.length == 0) send("disable_redo");
        }
    }

    push(layer_id, x, y, block, cursor) {
        const entry = {layerId: layer_id, x, y, block: clone_block(block)};
        if (cursor) entry.cursor = Object.assign({}, cursor);
        this.undo_buffer[this.undo_buffer.length - 1].data.push(entry);
    }

}

class TextModeDoc extends events.EventEmitter {
    async start_rendering() {
        if (!doc) return;
        rebuild_composite();
        const big_data = (doc.data.length > 80 * 1000);
        if (big_data) this.emit("start_rendering");
        render = await libtextmode.render_split(doc);
        if (big_data) this.emit("end_rendering");
        if (connection) connection.resize_cursors();
        this.emit("render");
    }

    ready() {
        if (!this.init) {
            this.emit("ready");
            this.init = true;
        }
    }

    async new_document({columns, rows, title, author, group, date, palette, font_name, use_9px_font, ice_colors, comments, data}) {
        const fresh_doc = libtextmode.new_document({columns, rows, title, author, group, date, palette, font_name, use_9px_font, ice_colors, comments, data});
        reset_layers_from_doc(fresh_doc);
        await this.start_rendering();
        this.emit("new_document");
        this.emit("active_layer_changed", active_layer_id);
        this.emit("layers_changed", this.layer_state());
        this.ready();
    }

    connect_to_server(server, pass) {
        this.emit("connecting");
        connection = new Connection(server, pass);
        connection.on("connected", async (remote_doc) => {
            this.emit("connected");
            doc = remote_doc;
            await this.start_rendering();
            this.emit("new_document");
            this.ready();
        });
        connection.on("refused", () => this.emit("refused"));
        connection.on("disconnected", () => this.emit("disconnected"));
        connection.on("unable_to_connect", () => this.emit("unable_to_connect"));
        connection.on("ice_colors", (value) => {
            doc.ice_colors = value;
            this.emit("ice_colors", doc.ice_colors);
        });
        connection.on("use_9px_font", (value) => {
            doc.use_9px_font = value;
            this.start_rendering().then(() => this.emit("use_9px_font", doc.use_9px_font));
        });
        connection.on("change_font", (font_name) => {
            doc.font_name = font_name;
            if (font_name == "C64 PETSCII unshifted" || font_name == "C64 PETSCII shifted") {
                if (libtextmode.has_ansi_palette(doc.palette)) {
                    doc.palette = libtextmode.c64;
                    this.emit("update_swatches");
                }
            } else {
                if (libtextmode.has_c64_palette(doc.palette)) {
                    doc.palette = libtextmode.ega;
                    this.emit("update_swatches");
                }
            }
            this.start_rendering().then(() => this.emit("change_font", doc.font_name));
        });
        connection.on("sauce", (title, author, group, comments) => {
            doc.title = title;
            doc.author = author;
            doc.group = group;
            doc.comments = comments;
            send("update_sauce", {title, author, group, comments});
        });
        connection.on("set_canvas_size", (columns, rows) => {
            this.undo_history.reset_undos();
            resize_layers(columns, rows);
            document.getElementById("drawing_grid").classList.add("hidden");
            send("uncheck_all_guides");
            this.start_rendering();
        });
        connection.on("goto_row", (line_no) => this.emit("goto_row", line_no));
        connection.on("goto_self", (line_no) => this.emit("goto_self"));
        connection.on("set_bg", (value) => this.emit("set_bg", value));
    }

    get connection() {return connection;}
    get render() {return render;}
    get font() {return render.font;}
    get font_bytes() {return render.font.bitmask;}
    get font_height() {return render.font.height;}
    get columns() {return doc.columns;}
    get rows() {return doc.rows;}
    get title() {return doc.title;}
    get author() {return doc.author;}
    get group() {return doc.group;}
    get comments() {return doc.comments;}
    get palette() {return doc.palette;}
    get font_name() {return doc.font_name;}
    get ice_colors() {return doc.ice_colors;}
    get use_9px_font() {return doc.use_9px_font;}
    get data() {return doc.data;}
    get c64_background() {return doc.c64_background;}
    set c64_background(value) {doc.c64_background = value;}

    set_sauce(title, author, group, comments) {
        doc.title = title;
        doc.author = author;
        doc.group = group;
        doc.comments = comments;
        send("update_sauce", {title, author, group, comments});
        if (connection) connection.sauce(doc.title, doc.author, doc.group, doc.comments);
    }

    set font_name(font_name) {
        doc.font_name = font_name;
        doc.font_bytes = undefined;
        if (font_name == "C64 PETSCII unshifted" || font_name == "C64 PETSCII shifted") {
            if (libtextmode.has_ansi_palette(doc.palette)) {
                doc.palette = libtextmode.c64;
                this.emit("update_swatches");
            }
        } else {
            if (libtextmode.has_c64_palette(doc.palette)) {
                doc.palette = libtextmode.ega;
                this.emit("update_swatches");
            }
        }
        this.start_rendering().then(() => this.emit("change_font", doc.font_name));
        if (connection) connection.change_font(doc.font_name);
    }

    set use_9px_font(value) {
        doc.use_9px_font = value;
        this.start_rendering().then(() => this.emit("use_9px_font", doc.use_9px_font));
        if (connection) connection.use_9px_font(doc.use_9px_font);
    }

    set ice_colors(value) {
        doc.ice_colors = value;
        this.emit("ice_colors", doc.ice_colors);
        if (connection) connection.ice_colors(doc.ice_colors);
    }

    at(x, y) {
        if (x < 0 || x >= doc.columns || y < 0 || y >= doc.rows) return;
        return doc.data[y * doc.columns + x];
    }

    get_blocks(sx, sy, dx, dy, opts) {
        return libtextmode.get_blocks(doc, sx, sy, dx, dy, opts);
    }

    change_data(x, y, code, fg, bg, prev_cursor, cursor, mirrored = true) {
        if (x < 0 || x >= doc.columns || y < 0 || y >= doc.rows) return;
        const layer = get_active_layer();
        if (!layer) return;
        ensure_layer_capacity(layer);
        const i = doc.columns * y + x;
        const previous_block = clone_block(layer.data[i]);
        if (prev_cursor) {
            this.undo_history.push(layer.id, x, y, previous_block, {prev_x: prev_cursor.prev_x, prev_y: prev_cursor.prev_y, post_x: cursor.x, post_y: cursor.y});
        } else {
            this.undo_history.push(layer.id, x, y, previous_block);
        }
        layer.data[i] = {code, fg, bg};
        rebuild_composite_at(x, y);
        const composite_block = doc.data[i];
        if (connection) connection.draw(x, y, composite_block);
        if (this.mirror_mode && mirrored) {
            const opposing_x = Math.floor(doc.columns / 2) - (x - Math.ceil(doc.columns / 2)) - 1;
            this.change_data(opposing_x, y, libtextmode.flip_code_x(code), fg, bg, undefined, undefined, false);
        }
    }

    clear_at(x, y, prev_cursor, cursor) {
        this.change_data(x, y, 32, 7, 0, prev_cursor, cursor);
    }

    start_undo() {
        this.undo_history.start_chunk();
    }

    get_half_block(x, y) {
        const text_y = Math.floor(y / 2);
        const is_top = (y % 2 == 0);
        const block = doc.data[doc.columns * text_y + x];
        let upper_block_color = 0;
        let lower_block_color = 0;
        let left_block_color = 0;
        let right_block_color = 0;
        let is_blocky = false;
        let is_vertically_blocky = false;
        switch (block.code) {
        case 0: case 32: case 255: upper_block_color = block.bg; lower_block_color = block.bg; is_blocky = true; break;
        case 220: upper_block_color = block.bg; lower_block_color = block.fg; is_blocky = true; break;
        case 223: upper_block_color = block.fg; lower_block_color = block.bg; is_blocky = true; break;
        case 219: upper_block_color = block.fg; lower_block_color = block.fg; is_blocky = true; break;
        case 221: left_block_color = block.fg; right_block_color = block.bg; is_vertically_blocky = true; break;
        case 222: left_block_color = block.bg; right_block_color = block.fg; is_vertically_blocky = true; break;
        default:
            if (block.fg == block.bg) {
                is_blocky = true;
                upper_block_color = block.fg;
                lower_block_color = block.fg;
            } else {
                is_blocky = false;
            }
        }
        return {x, y, text_y, is_blocky, is_vertically_blocky, upper_block_color, lower_block_color, left_block_color, right_block_color, is_top, fg: block.fg, bg: block.bg};
    }

    optimize_block(x, y) {
        const block = this.at(x, y);
        if (block.fg == 0) {
            if (block.bg == 0 || block.code == 219) {
                this.change_data(x, y, 32, 7, 0);
            } else {
                switch (block.code) {
                    case 220: this.change_data(x, y, 223, block.bg, block.fg); break;
                    case 223: this.change_data(x, y, 220, block.bg, block.fg); break;
                }
            }
        } else if (block.fg < 8 && block.bg >= 8) {
            const half_block = this.get_half_block(x, y);
            if (half_block.is_blocky) {
                switch (block.code) {
                    case 220: this.change_data(x, y, 223, block.bg, block.fg); break;
                    case 223: this.change_data(x, y, 220, block.bg, block.fg); break;
                }
            } else if (half_block.is_vertically_blocky) {
                switch (block.code) {
                    case 221: this.change_data(x, y, 222, block.bg, block.fg); break;
                    case 222: this.change_data(x, y, 221, block.bg, block.fg); break;
                }
            }
        }
    }

    set_half_block(x, y, col) {
        if (x < 0 || x >= doc.columns || y < 0 || y >= doc.rows * 2) return;
        const block = this.get_half_block(x, y);
        if (block.is_blocky) {
            if ((block.is_top && block.lower_block_color == col) || (!block.is_top && block.upper_block_color == col)) {
                this.change_data(x, block.text_y, 219, col, 0);
            } else if (block.is_top) {
                this.change_data(x, block.text_y, 223, col, block.lower_block_color);
            } else {
                this.change_data(x, block.text_y, 220, col, block.upper_block_color);
            }
        } else {
            if (block.is_top) {
                this.change_data(x, block.text_y, 223, col, block.bg);
            } else {
                this.change_data(x, block.text_y, 220, col, block.bg);
            }
        }
        this.optimize_block(block.x, block.text_y);
    }

    resize(columns, rows) {
        if (!connection) {
            this.undo_history.push_resize();
        } else {
            this.undo_history.reset_undos();
        }
        resize_layers(columns, rows);
        document.getElementById("drawing_grid").classList.add("hidden");
        send("uncheck_all_guides");
        this.start_rendering();
        if (connection) connection.set_canvas_size(columns, rows);
    }

    count_left(y) {
        for (let x = 0; x < doc.columns; x++) {
            const half_block = this.get_half_block(x, y * 2);
            if (!half_block.is_blocky || half_block.lower_block_color != 0 || half_block.lower_block_color != 0) return x;
        }
        return 0;
    }

    count_right(y) {
        for (let x = 0; x < doc.columns; x++) {
            const half_block = this.get_half_block(doc.columns - 1 - x, y * 2);
            if (!half_block.is_blocky || half_block.lower_block_color != 0 || half_block.lower_block_color != 0) return x;
        }
        return 0;
    }

    left_justify_line(y) {
        const count = this.count_left(y);
        if (count) {
            this.undo_history.start_chunk();
            for (let x = 0; x < doc.columns - count; x++) {
                const block = doc.data[y * doc.columns + x + count];
                this.change_data(x, y, block.code, block.fg, block.bg);
            }
            for (let x = doc.columns - count; x < doc.columns; x++) this.change_data(x, y, 32, 7, 0);
        }
    }

    right_justify_line(y) {
        const count = this.count_right(y);
        if (count) {
            this.undo_history.start_chunk();
            for (let x = doc.columns - 1; x > count - 1; x--) {
                const block = doc.data[y * doc.columns + x - count];
                this.change_data(x, y, block.code, block.fg, 0);
            }
            for (let x = count - 1; x >= 0; x--) this.change_data(x, y, 32, 7, 0);
        }
    }

    center_line(y) {
        const left = this.count_left(y);
        const right = this.count_right(y);
        if (left || right) {
            this.undo_history.start_chunk();
            const blocks = new Array(doc.columns - right - left);
            for (let i = 0; i < blocks.length; i++) blocks[i] = Object.assign(doc.data[y * doc.columns + left + i]);
            const new_left = Math.floor((left + right) / 2);
            for (let x = 0; x < new_left; x++) this.change_data(x, y, 32, 7, 0);
            for (let x = 0; x < blocks.length; x++) this.change_data(new_left + x, y, blocks[x].code, blocks[x].fg, blocks[x].bg);
            for (let x = 0; x < doc.columns - new_left - blocks.length; x++) this.change_data(new_left + blocks.length + x, y, 32, 7, 0);
        }
    }

    erase_line(y) {
        this.undo_history.start_chunk();
        for (let x = 0; x < doc.columns; x++) this.change_data(x, y, 32, 7, 0);
    }

    erase_to_start_of_line(x, y) {
        this.undo_history.start_chunk();
        for (let dx = 0; dx <= x; dx++) this.change_data(dx, y, 32, 7, 0);
    }

    erase_to_end_of_line(x, y) {
        this.undo_history.start_chunk();
        for (let dx = x; dx < doc.columns; dx++) this.change_data(dx, y, 32, 7, 0);
    }

    erase_column(x) {
        this.undo_history.start_chunk();
        for (let y = 0; y < doc.rows; y++) this.change_data(x, y, 32, 7, 0);
    }

    erase_to_start_of_column(x, y) {
        this.undo_history.start_chunk();
        for (let dy = 0; dy <= y; dy++) this.change_data(x, dy, 32, 7, 0);
    }

    erase_to_end_of_column(x, y) {
        this.undo_history.start_chunk();
        for (let dy = y; dy < doc.rows; dy++) this.change_data(x, dy, 32, 7, 0);
    }

    place(blocks, dx, dy, single_undo) {
        const mid_point = Math.floor(doc.columns / 2);
        const dont_mirror = dx < mid_point && dx + blocks.columns > mid_point;
        if (!single_undo) this.undo_history.start_chunk();
        for (let y = 0; y + dy < doc.rows && y < blocks.rows; y++) {
            for (let x = 0; x + dx < doc.columns && x < blocks.columns; x++) {
                const block = blocks.data[y * blocks.columns + x];
                if (!blocks.transparent || block.code != 32 || block.bg != 0) this.change_data(dx + x, dy + y, block.code, block.fg, block.bg, undefined, undefined, !dont_mirror);
            }
        }
    }

    fill_with_code(sx, sy, dx, dy, code, fg, bg) {
        this.undo_history.start_chunk();
        for (let y = sy; y <= dy; y++) {
            for (let x = sx; x <= dx; x++) {
                this.change_data(x, y, code, fg, bg);
            }
        }
    }

    erase(sx, sy, dx, dy) {
        this.fill_with_code(sx, sy, dx, dy, 32, 7, 0);
    }

    fill(sx, sy, dx, dy, col) {
        if (col == 0) {
            this.erase(sx, sy, dx, dy);
        } else {
            this.fill_with_code(sx, sy, dx, dy, 219, col, 0);
        }
    }

    undo() {
        this.undo_history.undo();
    }

    redo() {
        this.undo_history.redo();
    }

    insert_row(y) {
        if (connection) return;
        const removed = layer_insert_row(y);
        this.undo_history.push_insert_row(y, removed);
    }

    delete_row(y) {
        if (connection) return;
        const removed = layer_delete_row(y);
        this.undo_history.push_delete_row(y, removed);
    }

    insert_column(x) {
        if (connection) return;
        const removed = layer_insert_column(x);
        this.undo_history.push_insert_column(x, removed);
    }

    delete_column(x) {
        if (connection) return;
        const removed = layer_delete_column(x);
        this.undo_history.push_delete_column(x, removed);
    }

    scroll_canvas_up() {
        if (connection) return;
        layer_scroll_canvas_up();
        this.undo_history.push_scroll_canvas_up();
    }

    scroll_canvas_down() {
        if (connection) return;
        layer_scroll_canvas_down();
        this.undo_history.push_scroll_canvas_down();
    }

    scroll_canvas_left() {
        if (connection) return;
        layer_scroll_canvas_left();
        this.undo_history.push_scroll_canvas_left();
    }

    scroll_canvas_right() {
        if (connection) return;
        layer_scroll_canvas_right();
        this.undo_history.push_scroll_canvas_right();
    }

    layer_state() {
        return layers.map((layer, index) => ({
            id: layer.id,
            name: layer.name,
            visible: layer.visible,
            active: layer.id === active_layer_id,
            index
        }));
    }

    get_layers() {
        return this.layer_state();
    }

    get_active_layer_id() {
        return active_layer_id;
    }

    apply_layer_snapshot(snapshot) {
        if (!snapshot) return;
        restore_layer_snapshot(snapshot);
        this.emit("active_layer_changed", active_layer_id);
        this.emit("layers_changed", this.layer_state());
        this.start_rendering();
        if (!connection) send("document_changed");
    }

    set_active_layer(layer_id) {
        if (active_layer_id === layer_id) return;
        const layer = get_layer_by_id(layer_id);
        if (!layer) return;
        active_layer_id = layer_id;
        this.emit("active_layer_changed", layer_id);
        this.emit("layers_changed", this.layer_state());
    }

    create_layer(name) {
        const layer = create_layer_from_data(null, name);
        if (!layer) return;
        layers.push(layer);
        active_layer_id = layer.id;
        rebuild_composite();
        this.start_rendering();
        this.emit("active_layer_changed", active_layer_id);
        this.emit("layers_changed", this.layer_state());
        if (!connection) send("document_changed");
    }

    delete_layer(layer_id) {
        if (layers.length <= 1) return;
        const index = layers.findIndex((layer) => layer.id === layer_id);
        if (index === -1) return;
        layers.splice(index, 1);
        if (!get_active_layer() && layers.length) {
            const fallback = layers[Math.min(index, layers.length - 1)];
            active_layer_id = fallback ? fallback.id : null;
        }
        rebuild_composite();
        this.start_rendering();
        this.emit("active_layer_changed", active_layer_id);
        this.emit("layers_changed", this.layer_state());
        if (!connection) send("document_changed");
    }

    rename_layer(layer_id, name) {
        const layer = get_layer_by_id(layer_id);
        if (!layer) return;
        layer.name = name;
        this.emit("layers_changed", this.layer_state());
        if (!connection) send("document_changed");
    }

    set_layer_visibility(layer_id, visible) {
        const layer = get_layer_by_id(layer_id);
        if (!layer || layer.visible === visible) return;
        layer.visible = visible;
        rebuild_composite();
        this.start_rendering();
        this.emit("layers_changed", this.layer_state());
        if (!connection) send("document_changed");
    }

    move_layer(layer_id, new_index) {
        if (connection) return;
        const current_index = layers.findIndex((layer) => layer.id === layer_id);
        if (current_index === -1) return;
        const clamped_index = Math.max(0, Math.min(new_index, layers.length - 1));
        if (clamped_index === current_index) return;
        this.undo_history.start_chunk(undo_types.LAYER_REORDER, snapshot_layers_state());
        const [layer] = layers.splice(current_index, 1);
        layers.splice(clamped_index, 0, layer);
        rebuild_composite();
        this.start_rendering();
        this.emit("layers_changed", this.layer_state());
        if (!connection) send("document_changed");
    }

    move_layer_up(layer_id) {
        const current_index = layers.findIndex((layer) => layer.id === layer_id);
        if (current_index === -1 || current_index >= layers.length - 1) return;
        this.move_layer(layer_id, current_index + 1);
    }

    move_layer_down(layer_id) {
        const current_index = layers.findIndex((layer) => layer.id === layer_id);
        if (current_index <= 0) return;
        this.move_layer(layer_id, current_index - 1);
    }

    duplicate_layer(layer_id = active_layer_id) {
        if (connection) return;
        const source_layer = get_layer_by_id(layer_id);
        if (!source_layer) return;
        this.undo_history.start_chunk(undo_types.LAYER_DUPLICATE, snapshot_layers_state());
        const source_index = layers.findIndex((layer) => layer.id === source_layer.id);
        if (source_index === -1) return;
        const existing_names = new Set(layers.map((layer) => layer.name));
        const base_name = (source_layer.name && source_layer.name.trim().length) ? source_layer.name.trim() : `Layer ${source_index + 1}`;
        let duplicate_name = base_name;
        let suffix = 2;
        while (duplicate_name && existing_names.has(duplicate_name)) {
            duplicate_name = `${base_name} ${suffix++}`;
        }
        const duplicated = create_layer_from_data(source_layer.data, duplicate_name, source_layer.visible);
        layers.splice(source_index + 1, 0, duplicated);
        active_layer_id = duplicated.id;
        rebuild_composite();
        this.start_rendering();
        this.emit("active_layer_changed", active_layer_id);
        this.emit("layers_changed", this.layer_state());
        if (!connection) send("document_changed");
    }

    flatten_layers() {
        if (connection) return;
        if (layers.length <= 1) return;
        const active_layer = get_active_layer();
        if (!active_layer) return;
        this.undo_history.start_chunk(undo_types.LAYER_FLATTEN, snapshot_layers_state());
        rebuild_composite();
        const total = doc.columns * doc.rows;
        const merged_data = new Array(total);
        for (let i = 0; i < total; i++) {
            merged_data[i] = clone_block(doc.data[i]);
        }
        active_layer.data = merged_data;
        active_layer.visible = true;
        layers = layers.filter((layer) => layer.id === active_layer.id);
        next_layer_id = active_layer.id + 1;
        rebuild_composite();
        this.start_rendering();
        this.emit("active_layer_changed", active_layer_id);
        this.emit("layers_changed", this.layer_state());
        if (!connection) send("document_changed");
    }

    async open(file) {
        const manifest = await load_layers_manifest(file);
        if (manifest) {
            reset_layers_from_doc(manifest.baseDoc);
            layers = manifest.layers;
            if (layers.length === 0) {
                const fallback_doc = await libtextmode.read_file(file);
                reset_layers_from_doc(fallback_doc);
            } else {
                for (const layer of layers) ensure_layer_capacity(layer);
                next_layer_id = layers.reduce((max, layer) => Math.max(max, layer.id), 0) + 1;
                active_layer_id = manifest.activeLayerId;
                if (!get_active_layer()) active_layer_id = layers[0].id;
                rebuild_composite();
            }
        } else {
            const opened_doc = await libtextmode.read_file(file);
            reset_layers_from_doc(opened_doc);
        }
        this.undo_history.reset_undos();
        this.file = file;
        await this.start_rendering();
        this.emit("new_document");
        this.emit("active_layer_changed", active_layer_id);
        this.emit("layers_changed", this.layer_state());
        this.ready();
        send("set_file", {file: this.file});
    }

    async save(save_without_sauce) {
        if (!this.file) return;
        rebuild_composite();
        await libtextmode.write_file(this, this.file, {save_without_sauce});
        await save_layers_manifest(this.file, {save_without_sauce});
        if (!connection) send("set_file", {file: this.file});
    }

    async share_online() {
        const default_palette = libtextmode.has_ansi_palette(doc.palette);
        const bytes = default_palette ? libtextmode.encode_as_ansi(doc) : libtextmode.encode_as_xbin(doc);
        const extension = (default_palette) ? "ans" : "xb";
        const filename = (this.file) ? path.basename(this.file) : "unknown" + '.' + extension;
        const req = await fetch(`https://api.16colo.rs/v1/paste?key=${SIXTEEN_COLORS_API_KEY}&extension=${extension}&retention=${retention}&filename=${filename}`, {
            body: `file=${Buffer.from(bytes).toString("base64")}`,
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
            },
            method: "POST"
        });
        const resp = await req.json();
        if (resp.results) return resp.results.gallery;
    }

    async save_backup(file) {
        rebuild_composite();
        await libtextmode.write_file(this, file);
    }

    async export_as_utf8(file) {
        rebuild_composite();
        await libtextmode.write_file(this, file, {utf8: true});
    }

    export_as_png(file) {
        rebuild_composite();
        libtextmode.export_as_png(this, render, file);
    }

    export_as_apng(file) {
        rebuild_composite();
        libtextmode.export_as_apng(render, file);
    }

    constructor() {
        super();
        this.init = false;
        this.mirror_mode = false;
        this.undo_history = new UndoHistory(this);
        this.undo_history.on("resize", () => this.start_rendering());
        on("ice_colors", (event, value) => this.ice_colors = value);
        on("use_9px_font", (event, value) => this.use_9px_font = value);
        on("change_font", (event, font_name) => this.font_name = font_name);
        on("get_sauce_info", (event) => send_sync("get_sauce_info", {title: doc.title, author: doc.author, group: doc.group, comments: doc.comments}));
        on("get_canvas_size", (event) => send_sync("get_canvas_size", {columns: doc.columns, rows: doc.rows}));
        on("set_canvas_size", (event, {columns, rows}) => this.resize(columns, rows));
        on("set_sauce_info", (event, {title, author, group, comments}) => this.set_sauce(title, author, group, comments));
        on("mirror_mode", (event, value) => this.mirror_mode = value);
        chat.on("goto_row", (line_no) => this.emit("goto_row", line_no));
    }
}

module.exports = new TextModeDoc();

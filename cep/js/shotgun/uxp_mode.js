// Copyright (c) 2026 Autodesk Inc.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Shotgun Pipeline Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Shotgun Pipeline Toolkit Source Code License. All rights
// not expressly granted therein are reserved by Autodesk Inc.

"use strict";

// namespace
var sg_uxp_mode = sg_uxp_mode || {};

// Photoshop can run the Flow Production Tracking UXP plugin instead of this
// extension. When it does, this extension must stay out of the way: no panel
// and no engine.

// Set by the launcher when it started an engine for the UXP plugin.
sg_uxp_mode.port_env_var = "SHOTGUN_ADOBE_UXP_PORT";

// The switch that selects the UXP plugin for Photoshop.
sg_uxp_mode.switch_env_var = "SHOTGUN_ADOBE_PHOTOSHOP_UXP";

// Host app ids the UXP plugin replaces this extension in.
sg_uxp_mode.uxp_app_ids = ["PHSP", "PHXS"];

// Calls callback(true) if this extension should stay inactive because the
// UXP plugin is in use, and callback(false) otherwise.
//
// The environment is read through ExtendScript, as for the framework location,
// so it's Photoshop's environment whatever the platform.
sg_uxp_mode.check = function(cs_interface, callback) {

    const app_id = cs_interface.hostEnvironment.appId;
    if (sg_uxp_mode.uxp_app_ids.indexOf(app_id) === -1) {
        callback(false);
        return;
    }

    const script =
        "$.getenv('" + sg_uxp_mode.port_env_var + "') + '|' + " +
        "$.getenv('" + sg_uxp_mode.switch_env_var + "')";

    cs_interface.evalScript(script, function(result) {
        // $.getenv returns null for unset variables, which joins as "null".
        // Anything else, like "EvalScript error.", leaves the extension on.
        const parts = String(result).split("|");
        if (parts.length !== 2) {
            callback(false);
            return;
        }
        const port = parts[0] === "null" ? "" : parts[0].trim();
        const flag = parts[1] === "null" ? "" : parts[1].trim().toLowerCase();

        // Same values as uxp_enabled() in tk-photoshopcc's bootstrap.
        const switched_on = ["1", "true", "yes", "on"].indexOf(flag) !== -1;
        callback(port !== "" || switched_on);
    });
};

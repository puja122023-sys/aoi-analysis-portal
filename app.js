import WebMap from "https://js.arcgis.com/4.29/@arcgis/core/WebMap.js";
import MapView from "https://js.arcgis.com/4.29/@arcgis/core/views/MapView.js";
import request from "https://js.arcgis.com/4.29/@arcgis/core/request.js";
import FeatureLayer from "https://js.arcgis.com/4.29/@arcgis/core/layers/FeatureLayer.js";
import Graphic from "https://js.arcgis.com/4.29/@arcgis/core/Graphic.js";
import * as geometryEngine from "https://js.arcgis.com/4.29/@arcgis/core/geometry/geometryEngine.js";

const webmap = new WebMap({
    portalItem: { id: "7ac0c0165ba944f7a4755ee97a1f0293" }
});

const view = new MapView({
    container: "viewDiv",
    map: webmap
});

view.ui.add(document.getElementById("sidebar"), "top-right");

const statusText = document.getElementById("upload-status");
const resultsList = document.getElementById("resultsList");
const resultBtn = document.getElementById("resultBtn");
const reportBtn = document.getElementById("reportBtn");

let uploadedLayers = []; 
let analysisData = []; 

document.getElementById("inFile").addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (file && file.name.toLowerCase().endsWith(".zip")) {
        generateFeatureCollection(file.name);
    }
});

function generateFeatureCollection(fileName) {
    let name = fileName.split(/\\|\//).pop().split(".").shift();
    statusText.innerText = "Processing...";
    statusText.style.color = "blue";

    const params = {
        name: name,
        targetSR: view.spatialReference,
        maxAllowableOffset: 10,
        generalize: true,
        reducePrecision: true,
        numberOfDigitsAfterDecimal: 0
    };

    const myContent = {
        filetype: "shapefile",
        publishParameters: JSON.stringify(params),
        f: "json"
    };

    request("https://www.arcgis.com/sharing/rest/content/features/generate", {
        query: myContent,
        body: document.getElementById("uploadForm"),
        responseType: "json"
    })
    .then((response) => {
        addShapefileToMap(response.data.featureCollection);
    })
    .catch((err) => {
        statusText.innerText = "Error: File too large or invalid.";
        statusText.style.color = "red";
        console.error(err);
    });
}

function addShapefileToMap(featureCollection) {
    const layers = featureCollection.layers.map((layer) => {
        const sanitizedFields = layer.layerDefinition.fields.map(field => {
            const f = { ...field };
            const typeMap = {
                "esriFieldTypeDouble": "double",
                "esriFieldTypeInteger": "integer",
                "esriFieldTypeString": "string",
                "esriFieldTypeOID": "oid",
                "esriFieldTypeSmallInteger": "small-integer",
                "esriFieldTypeDate": "date"
            };
            if (typeMap[f.type]) f.type = typeMap[f.type];
            return f;
        });

        const fl = new FeatureLayer({
            source: layer.featureSet.features.map((f) => Graphic.fromJSON(f)),
            fields: sanitizedFields,
            objectIdField: layer.layerDefinition.objectIdField || "FID", 
            title: "AOI: " + layer.layerDefinition.name,
            renderer: {
                type: "simple",
                symbol: {
                    type: "simple-fill",
                    color: [0, 255, 255, 0.4],
                    outline: { color: [0, 255, 255], width: 2 }
                }
            }
        });
        return fl;
    });

    view.map.addMany(layers);
    uploadedLayers.push(...layers);

    const layer = layers[0];
    layer.load().then(() => {
        view.goTo(layer.fullExtent, { duration: 1500, easing: "ease-in-out" });
        statusText.innerText = "Success! Zoomed to AOI.";
        statusText.style.color = "green";
    });
}

resultBtn.onclick = async () => {
    if (uploadedLayers.length === 0) {
        resultsList.innerHTML = "<p style='color:red'>Please upload an AOI first.</p>";
        return;
    }

    resultsList.innerHTML = "Querying intersections...";
    analysisData = []; 
    
    try {
        const aoiGeometries = [];
        const originalAOILayers = uploadedLayers.filter(l => l.title.includes("AOI:"));
        
        for (const layer of originalAOILayers) {
            const query = await layer.queryFeatures();
            query.features.forEach(f => aoiGeometries.push(f.geometry));
        }
        const unionAOI = geometryEngine.union(aoiGeometries);

        let resultsHTML = "<b>Intersecting Portal Layers:</b><ul>";
        let foundAny = false;

        for (const layer of webmap.layers.toArray()) {
            if (layer.type === "feature" && !layer.title.includes("AOI:")) {
                await layer.load();
                const spatialQuery = layer.createQuery();
                spatialQuery.geometry = unionAOI;
                spatialQuery.spatialRelationship = "intersects";
                spatialQuery.returnGeometry = true;
                spatialQuery.outFields = ["*"];

                const featureSet = await layer.queryFeatures(spatialQuery);

                if (featureSet.features.length > 0) {
                    foundAny = true;
                    resultsHTML += `<li>${layer.title}: <b>${featureSet.features.length}</b></li>`;
                    
                    analysisData.push({
                        title: layer.title,
                        features: featureSet.features
                    });

                    const resultLayer = new FeatureLayer({
                        source: featureSet.features,
                        fields: layer.fields,
                        objectIdField: layer.objectIdField,
                        title: "Results: " + layer.title,
                        renderer: layer.renderer 
                    });

                    view.map.add(resultLayer, 0); 
                    uploadedLayers.push(resultLayer);
                }
            }
        }

        originalAOILayers.forEach(aoiLayer => {
            view.map.reorder(aoiLayer, view.map.layers.length - 1);
        });

        resultsList.innerHTML = foundAny ? resultsHTML + "</ul>" : "No intersections found.";
        if (foundAny) reportBtn.style.display = "block"; 
        
    } catch (error) {
        console.error(error);
        resultsList.innerHTML = "Error during analysis.";
    }
};

reportBtn.onclick = async () => {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF();
    statusText.innerText = "Capturing snapshots...";

    const resultLayers = view.map.layers.filter(lyr => lyr.title.includes("Results:"));
    const aoiLayers = view.map.layers.filter(lyr => lyr.title.includes("AOI:"));

    for (let i = 0; i < analysisData.length; i++) {
        if (i > 0) doc.addPage();
        const item = analysisData[i];

        resultLayers.forEach(lyr => lyr.visible = false);
        const currentLayer = resultLayers.find(lyr => lyr.title.includes(item.title));
        if (currentLayer) currentLayer.visible = true;
        aoiLayers.forEach(lyr => lyr.visible = true);

        await view.when();
        await new Promise(resolve => setTimeout(resolve, 1500)); 

        const screenshot = await view.takeScreenshot({ format: "jpg", quality: 80, width: 1200 });

        doc.setFontSize(18);
        doc.setTextColor(0, 94, 149);
        doc.text("Critical Issue Analysis Report", 20, 20);
        doc.setFontSize(12);
        doc.setTextColor(50);
        doc.text(`Layer: ${item.title}`, 20, 30);

        if (screenshot && screenshot.dataUrl) {
            doc.addImage(screenshot.dataUrl, "JPEG", 20, 38, 170, 90);
        }

        const rows = Object.entries(item.features[0].attributes)
            .filter(([_, val]) => val !== null)
            .map(([key, val]) => [key, String(val)]);

        doc.autoTable({
            startY: 135,
            head: [['Attribute Field', 'Value']],
            body: rows,
            theme: 'striped',
            headStyles: { fillColor: [0, 94, 149] }
        });
    }

    resultLayers.forEach(lyr => lyr.visible = true);
    doc.save(`Report_${Date.now()}.pdf`);
    statusText.innerText = "Report Complete!";
};

document.getElementById("clearBtn").onclick = () => {
    view.map.removeMany(uploadedLayers);
    uploadedLayers = [];
    analysisData = [];
    reportBtn.style.display = "none";
    document.getElementById("uploadForm").reset();
    statusText.innerText = "";
    resultsList.innerHTML = "";
};

document.getElementById("closeBtn").onclick = () => {
    document.getElementById("sidebar").style.display = "none";
};
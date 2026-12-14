// Generated from portal.openapi.json. Do not edit.
"use strict";
export const validateCatalog = validate20;
const schema31 = {"$defs":{"Action":{"type":"object","properties":{"label":{"type":"string","pattern":"\\S"},"route":{"type":"string","pattern":"^/(?!/)"},"keywords":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1}},"required":["label","route","keywords"],"additionalProperties":false},"Tier":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"order":{"type":"integer"},"visible_roles":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"collapse_by_default":{"type":"boolean"},"default_visible":{"type":"boolean"}},"required":["id","label","order","visible_roles","collapse_by_default","default_visible"],"additionalProperties":false},"Theme":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"description":{"type":"string","pattern":"\\S"}},"required":["id","label","description"],"additionalProperties":false},"Entry":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"name":{"type":"string","pattern":"\\S"},"port":{"type":"integer","minimum":1,"maximum":65535},"category":{"type":"string","pattern":"\\S"},"path":{"type":"string","pattern":"\\S"},"access":{"enum":["host","portal","loopback","fixed"]},"icon":{"type":"string","pattern":"\\S"},"color":{"type":"string","pattern":"\\S"},"note":{"type":"string","pattern":"\\S"},"host":{"type":"string","pattern":"\\S"},"legacy_id":{"type":"string","pattern":"\\S"},"base_url":{"type":"string","pattern":"\\S"},"summary":{"type":"string","pattern":"\\S"},"tier":{"type":"string","pattern":"\\S"},"boundary":{"type":"object","properties":{"owns":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"not_owns":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1}},"required":["owns","not_owns"],"additionalProperties":false},"actions":{"type":"array","items":{"$ref":"#/$defs/Action"},"minItems":1},"theme_group":{"type":"string","pattern":"\\S"},"ops_isolation":{"type":"object","properties":{"restricted_features":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"required_role":{"type":"string","pattern":"\\S"}},"required":["restricted_features","required_role"],"additionalProperties":false},"snapshot_meta":{"type":"object","properties":{"captured_at":{"type":"string","pattern":"\\S"},"object_count":{"type":"integer"},"field_count":{"type":"integer"},"is_static":{"type":"boolean"}},"required":["captured_at","object_count","field_count","is_static"],"additionalProperties":false}},"required":["id","name","port","category","path","access","icon","color","legacy_id","base_url","summary","tier","boundary","actions"],"additionalProperties":false},"Catalog":{"type":"object","properties":{"schema_version":{"const":"2.0.0"},"updated_at":{"type":"string","pattern":"\\S"},"tiers":{"type":"array","items":{"$ref":"#/$defs/Tier"}},"themes":{"type":"array","items":{"$ref":"#/$defs/Theme"}},"entries":{"type":"array","items":{"$ref":"#/$defs/Entry"}}},"required":["schema_version","updated_at","tiers","themes","entries"],"additionalProperties":false},"Service":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"name":{"type":"string","pattern":"\\S"},"port":{"type":"integer","minimum":1,"maximum":65535},"category":{"type":"string","pattern":"\\S"},"path":{"type":"string","pattern":"\\S"},"access":{"enum":["host","portal","loopback","fixed"]},"icon":{"type":"string","pattern":"\\S"},"color":{"type":"string","pattern":"\\S"},"note":{"type":"string","pattern":"\\S"},"host":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"description":{"type":"string","pattern":"\\S"},"tags":{"type":"array","items":{"type":"string","pattern":"\\S"}}},"required":["id","name","port","category","path","access","icon","color","label","description","tags"],"additionalProperties":false},"Services":{"type":"object","properties":{"services":{"type":"array","items":{"$ref":"#/$defs/Service"}}},"required":["services"],"additionalProperties":false},"Health":{"type":"object","properties":{"status":{"const":"ok"},"service":{"const":"infomat-portal"},"version":{"type":"string","pattern":"\\S"}},"required":["status","service","version"],"additionalProperties":false},"Status":{"type":"object","properties":{"checkedAt":{"type":"string","pattern":"\\S"},"scope":{"const":"webpage"},"services":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"state":{"enum":["reachable","unreachable","unexpected"]},"httpStatus":{"type":"integer"},"durationMs":{"type":"number"}},"required":["id","state"],"additionalProperties":false}}},"required":["scope","services"],"additionalProperties":false},"Failure":{"type":"object","properties":{"error":{"type":"string","pattern":"\\S"}},"required":["error"],"additionalProperties":false}},"$ref":"#/$defs/Catalog"};
const schema32 = {"type":"object","properties":{"schema_version":{"const":"2.0.0"},"updated_at":{"type":"string","pattern":"\\S"},"tiers":{"type":"array","items":{"$ref":"#/$defs/Tier"}},"themes":{"type":"array","items":{"$ref":"#/$defs/Theme"}},"entries":{"type":"array","items":{"$ref":"#/$defs/Entry"}}},"required":["schema_version","updated_at","tiers","themes","entries"],"additionalProperties":false};
const schema33 = {"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"order":{"type":"integer"},"visible_roles":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"collapse_by_default":{"type":"boolean"},"default_visible":{"type":"boolean"}},"required":["id","label","order","visible_roles","collapse_by_default","default_visible"],"additionalProperties":false};
const schema34 = {"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"description":{"type":"string","pattern":"\\S"}},"required":["id","label","description"],"additionalProperties":false};
const pattern4 = new RegExp("\\S", "u");
const schema35 = {"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"name":{"type":"string","pattern":"\\S"},"port":{"type":"integer","minimum":1,"maximum":65535},"category":{"type":"string","pattern":"\\S"},"path":{"type":"string","pattern":"\\S"},"access":{"enum":["host","portal","loopback","fixed"]},"icon":{"type":"string","pattern":"\\S"},"color":{"type":"string","pattern":"\\S"},"note":{"type":"string","pattern":"\\S"},"host":{"type":"string","pattern":"\\S"},"legacy_id":{"type":"string","pattern":"\\S"},"base_url":{"type":"string","pattern":"\\S"},"summary":{"type":"string","pattern":"\\S"},"tier":{"type":"string","pattern":"\\S"},"boundary":{"type":"object","properties":{"owns":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"not_owns":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1}},"required":["owns","not_owns"],"additionalProperties":false},"actions":{"type":"array","items":{"$ref":"#/$defs/Action"},"minItems":1},"theme_group":{"type":"string","pattern":"\\S"},"ops_isolation":{"type":"object","properties":{"restricted_features":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"required_role":{"type":"string","pattern":"\\S"}},"required":["restricted_features","required_role"],"additionalProperties":false},"snapshot_meta":{"type":"object","properties":{"captured_at":{"type":"string","pattern":"\\S"},"object_count":{"type":"integer"},"field_count":{"type":"integer"},"is_static":{"type":"boolean"}},"required":["captured_at","object_count","field_count","is_static"],"additionalProperties":false}},"required":["id","name","port","category","path","access","icon","color","legacy_id","base_url","summary","tier","boundary","actions"],"additionalProperties":false};
const schema36 = {"type":"object","properties":{"label":{"type":"string","pattern":"\\S"},"route":{"type":"string","pattern":"^/(?!/)"},"keywords":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1}},"required":["label","route","keywords"],"additionalProperties":false};
const func1 = Object.prototype.hasOwnProperty;
const pattern26 = new RegExp("^/(?!/)", "u");

function validate22(data, {instancePath="", parentData, parentDataProperty, rootData=data, dynamicAnchors={}}={}){
let vErrors = null;
let errors = 0;
const evaluated0 = validate22.evaluated;
if(evaluated0.dynamicProps){
evaluated0.props = undefined;
}
if(evaluated0.dynamicItems){
evaluated0.items = undefined;
}
if(errors === 0){
if(data && typeof data == "object" && !Array.isArray(data)){
let missing0;
if(((((((((((((((data.id === undefined) && (missing0 = "id")) || ((data.name === undefined) && (missing0 = "name"))) || ((data.port === undefined) && (missing0 = "port"))) || ((data.category === undefined) && (missing0 = "category"))) || ((data.path === undefined) && (missing0 = "path"))) || ((data.access === undefined) && (missing0 = "access"))) || ((data.icon === undefined) && (missing0 = "icon"))) || ((data.color === undefined) && (missing0 = "color"))) || ((data.legacy_id === undefined) && (missing0 = "legacy_id"))) || ((data.base_url === undefined) && (missing0 = "base_url"))) || ((data.summary === undefined) && (missing0 = "summary"))) || ((data.tier === undefined) && (missing0 = "tier"))) || ((data.boundary === undefined) && (missing0 = "boundary"))) || ((data.actions === undefined) && (missing0 = "actions"))){
validate22.errors = [{instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: missing0},message:"must have required property '"+missing0+"'"}];
return false;
}
else {
const _errs1 = errors;
for(const key0 in data){
if(!(func1.call(schema35.properties, key0))){
validate22.errors = [{instancePath,schemaPath:"#/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key0},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs1 === errors){
if(data.id !== undefined){
let data0 = data.id;
const _errs2 = errors;
if(errors === _errs2){
if(typeof data0 === "string"){
if(!pattern4.test(data0)){
validate22.errors = [{instancePath:instancePath+"/id",schemaPath:"#/properties/id/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/id",schemaPath:"#/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs2 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.name !== undefined){
let data1 = data.name;
const _errs4 = errors;
if(errors === _errs4){
if(typeof data1 === "string"){
if(!pattern4.test(data1)){
validate22.errors = [{instancePath:instancePath+"/name",schemaPath:"#/properties/name/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/name",schemaPath:"#/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs4 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.port !== undefined){
let data2 = data.port;
const _errs6 = errors;
if(!(((typeof data2 == "number") && (!(data2 % 1) && !isNaN(data2))) && (isFinite(data2)))){
validate22.errors = [{instancePath:instancePath+"/port",schemaPath:"#/properties/port/type",keyword:"type",params:{type: "integer"},message:"must be integer"}];
return false;
}
if(errors === _errs6){
if((typeof data2 == "number") && (isFinite(data2))){
if(data2 > 65535 || isNaN(data2)){
validate22.errors = [{instancePath:instancePath+"/port",schemaPath:"#/properties/port/maximum",keyword:"maximum",params:{comparison: "<=", limit: 65535},message:"must be <= 65535"}];
return false;
}
else {
if(data2 < 1 || isNaN(data2)){
validate22.errors = [{instancePath:instancePath+"/port",schemaPath:"#/properties/port/minimum",keyword:"minimum",params:{comparison: ">=", limit: 1},message:"must be >= 1"}];
return false;
}
}
}
}
var valid0 = _errs6 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.category !== undefined){
let data3 = data.category;
const _errs8 = errors;
if(errors === _errs8){
if(typeof data3 === "string"){
if(!pattern4.test(data3)){
validate22.errors = [{instancePath:instancePath+"/category",schemaPath:"#/properties/category/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/category",schemaPath:"#/properties/category/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs8 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.path !== undefined){
let data4 = data.path;
const _errs10 = errors;
if(errors === _errs10){
if(typeof data4 === "string"){
if(!pattern4.test(data4)){
validate22.errors = [{instancePath:instancePath+"/path",schemaPath:"#/properties/path/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/path",schemaPath:"#/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs10 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.access !== undefined){
let data5 = data.access;
const _errs12 = errors;
if(!((((data5 === "host") || (data5 === "portal")) || (data5 === "loopback")) || (data5 === "fixed"))){
validate22.errors = [{instancePath:instancePath+"/access",schemaPath:"#/properties/access/enum",keyword:"enum",params:{allowedValues: schema35.properties.access.enum},message:"must be equal to one of the allowed values"}];
return false;
}
var valid0 = _errs12 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.icon !== undefined){
let data6 = data.icon;
const _errs13 = errors;
if(errors === _errs13){
if(typeof data6 === "string"){
if(!pattern4.test(data6)){
validate22.errors = [{instancePath:instancePath+"/icon",schemaPath:"#/properties/icon/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/icon",schemaPath:"#/properties/icon/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs13 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.color !== undefined){
let data7 = data.color;
const _errs15 = errors;
if(errors === _errs15){
if(typeof data7 === "string"){
if(!pattern4.test(data7)){
validate22.errors = [{instancePath:instancePath+"/color",schemaPath:"#/properties/color/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/color",schemaPath:"#/properties/color/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs15 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.note !== undefined){
let data8 = data.note;
const _errs17 = errors;
if(errors === _errs17){
if(typeof data8 === "string"){
if(!pattern4.test(data8)){
validate22.errors = [{instancePath:instancePath+"/note",schemaPath:"#/properties/note/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/note",schemaPath:"#/properties/note/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs17 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.host !== undefined){
let data9 = data.host;
const _errs19 = errors;
if(errors === _errs19){
if(typeof data9 === "string"){
if(!pattern4.test(data9)){
validate22.errors = [{instancePath:instancePath+"/host",schemaPath:"#/properties/host/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/host",schemaPath:"#/properties/host/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs19 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.legacy_id !== undefined){
let data10 = data.legacy_id;
const _errs21 = errors;
if(errors === _errs21){
if(typeof data10 === "string"){
if(!pattern4.test(data10)){
validate22.errors = [{instancePath:instancePath+"/legacy_id",schemaPath:"#/properties/legacy_id/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/legacy_id",schemaPath:"#/properties/legacy_id/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs21 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.base_url !== undefined){
let data11 = data.base_url;
const _errs23 = errors;
if(errors === _errs23){
if(typeof data11 === "string"){
if(!pattern4.test(data11)){
validate22.errors = [{instancePath:instancePath+"/base_url",schemaPath:"#/properties/base_url/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/base_url",schemaPath:"#/properties/base_url/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs23 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.summary !== undefined){
let data12 = data.summary;
const _errs25 = errors;
if(errors === _errs25){
if(typeof data12 === "string"){
if(!pattern4.test(data12)){
validate22.errors = [{instancePath:instancePath+"/summary",schemaPath:"#/properties/summary/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/summary",schemaPath:"#/properties/summary/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs25 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.tier !== undefined){
let data13 = data.tier;
const _errs27 = errors;
if(errors === _errs27){
if(typeof data13 === "string"){
if(!pattern4.test(data13)){
validate22.errors = [{instancePath:instancePath+"/tier",schemaPath:"#/properties/tier/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/tier",schemaPath:"#/properties/tier/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs27 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.boundary !== undefined){
let data14 = data.boundary;
const _errs29 = errors;
if(errors === _errs29){
if(data14 && typeof data14 == "object" && !Array.isArray(data14)){
let missing1;
if(((data14.owns === undefined) && (missing1 = "owns")) || ((data14.not_owns === undefined) && (missing1 = "not_owns"))){
validate22.errors = [{instancePath:instancePath+"/boundary",schemaPath:"#/properties/boundary/required",keyword:"required",params:{missingProperty: missing1},message:"must have required property '"+missing1+"'"}];
return false;
}
else {
const _errs31 = errors;
for(const key1 in data14){
if(!((key1 === "owns") || (key1 === "not_owns"))){
validate22.errors = [{instancePath:instancePath+"/boundary",schemaPath:"#/properties/boundary/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key1},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs31 === errors){
if(data14.owns !== undefined){
let data15 = data14.owns;
const _errs32 = errors;
if(errors === _errs32){
if(Array.isArray(data15)){
if(data15.length < 1){
validate22.errors = [{instancePath:instancePath+"/boundary/owns",schemaPath:"#/properties/boundary/properties/owns/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"}];
return false;
}
else {
var valid2 = true;
const len0 = data15.length;
for(let i0=0; i0<len0; i0++){
let data16 = data15[i0];
const _errs34 = errors;
if(errors === _errs34){
if(typeof data16 === "string"){
if(!pattern4.test(data16)){
validate22.errors = [{instancePath:instancePath+"/boundary/owns/" + i0,schemaPath:"#/properties/boundary/properties/owns/items/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/boundary/owns/" + i0,schemaPath:"#/properties/boundary/properties/owns/items/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid2 = _errs34 === errors;
if(!valid2){
break;
}
}
}
}
else {
validate22.errors = [{instancePath:instancePath+"/boundary/owns",schemaPath:"#/properties/boundary/properties/owns/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid1 = _errs32 === errors;
}
else {
var valid1 = true;
}
if(valid1){
if(data14.not_owns !== undefined){
let data17 = data14.not_owns;
const _errs36 = errors;
if(errors === _errs36){
if(Array.isArray(data17)){
if(data17.length < 1){
validate22.errors = [{instancePath:instancePath+"/boundary/not_owns",schemaPath:"#/properties/boundary/properties/not_owns/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"}];
return false;
}
else {
var valid3 = true;
const len1 = data17.length;
for(let i1=0; i1<len1; i1++){
let data18 = data17[i1];
const _errs38 = errors;
if(errors === _errs38){
if(typeof data18 === "string"){
if(!pattern4.test(data18)){
validate22.errors = [{instancePath:instancePath+"/boundary/not_owns/" + i1,schemaPath:"#/properties/boundary/properties/not_owns/items/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/boundary/not_owns/" + i1,schemaPath:"#/properties/boundary/properties/not_owns/items/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs38 === errors;
if(!valid3){
break;
}
}
}
}
else {
validate22.errors = [{instancePath:instancePath+"/boundary/not_owns",schemaPath:"#/properties/boundary/properties/not_owns/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid1 = _errs36 === errors;
}
else {
var valid1 = true;
}
}
}
}
}
else {
validate22.errors = [{instancePath:instancePath+"/boundary",schemaPath:"#/properties/boundary/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
var valid0 = _errs29 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.actions !== undefined){
let data19 = data.actions;
const _errs40 = errors;
if(errors === _errs40){
if(Array.isArray(data19)){
if(data19.length < 1){
validate22.errors = [{instancePath:instancePath+"/actions",schemaPath:"#/properties/actions/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"}];
return false;
}
else {
var valid4 = true;
const len2 = data19.length;
for(let i2=0; i2<len2; i2++){
let data20 = data19[i2];
const _errs42 = errors;
const _errs43 = errors;
if(errors === _errs43){
if(data20 && typeof data20 == "object" && !Array.isArray(data20)){
let missing2;
if((((data20.label === undefined) && (missing2 = "label")) || ((data20.route === undefined) && (missing2 = "route"))) || ((data20.keywords === undefined) && (missing2 = "keywords"))){
validate22.errors = [{instancePath:instancePath+"/actions/" + i2,schemaPath:"#/$defs/Action/required",keyword:"required",params:{missingProperty: missing2},message:"must have required property '"+missing2+"'"}];
return false;
}
else {
const _errs45 = errors;
for(const key2 in data20){
if(!(((key2 === "label") || (key2 === "route")) || (key2 === "keywords"))){
validate22.errors = [{instancePath:instancePath+"/actions/" + i2,schemaPath:"#/$defs/Action/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key2},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs45 === errors){
if(data20.label !== undefined){
let data21 = data20.label;
const _errs46 = errors;
if(errors === _errs46){
if(typeof data21 === "string"){
if(!pattern4.test(data21)){
validate22.errors = [{instancePath:instancePath+"/actions/" + i2+"/label",schemaPath:"#/$defs/Action/properties/label/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/actions/" + i2+"/label",schemaPath:"#/$defs/Action/properties/label/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid6 = _errs46 === errors;
}
else {
var valid6 = true;
}
if(valid6){
if(data20.route !== undefined){
let data22 = data20.route;
const _errs48 = errors;
if(errors === _errs48){
if(typeof data22 === "string"){
if(!pattern26.test(data22)){
validate22.errors = [{instancePath:instancePath+"/actions/" + i2+"/route",schemaPath:"#/$defs/Action/properties/route/pattern",keyword:"pattern",params:{pattern: "^/(?!/)"},message:"must match pattern \""+"^/(?!/)"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/actions/" + i2+"/route",schemaPath:"#/$defs/Action/properties/route/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid6 = _errs48 === errors;
}
else {
var valid6 = true;
}
if(valid6){
if(data20.keywords !== undefined){
let data23 = data20.keywords;
const _errs50 = errors;
if(errors === _errs50){
if(Array.isArray(data23)){
if(data23.length < 1){
validate22.errors = [{instancePath:instancePath+"/actions/" + i2+"/keywords",schemaPath:"#/$defs/Action/properties/keywords/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"}];
return false;
}
else {
var valid7 = true;
const len3 = data23.length;
for(let i3=0; i3<len3; i3++){
let data24 = data23[i3];
const _errs52 = errors;
if(errors === _errs52){
if(typeof data24 === "string"){
if(!pattern4.test(data24)){
validate22.errors = [{instancePath:instancePath+"/actions/" + i2+"/keywords/" + i3,schemaPath:"#/$defs/Action/properties/keywords/items/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/actions/" + i2+"/keywords/" + i3,schemaPath:"#/$defs/Action/properties/keywords/items/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid7 = _errs52 === errors;
if(!valid7){
break;
}
}
}
}
else {
validate22.errors = [{instancePath:instancePath+"/actions/" + i2+"/keywords",schemaPath:"#/$defs/Action/properties/keywords/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid6 = _errs50 === errors;
}
else {
var valid6 = true;
}
}
}
}
}
}
else {
validate22.errors = [{instancePath:instancePath+"/actions/" + i2,schemaPath:"#/$defs/Action/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
var valid4 = _errs42 === errors;
if(!valid4){
break;
}
}
}
}
else {
validate22.errors = [{instancePath:instancePath+"/actions",schemaPath:"#/properties/actions/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid0 = _errs40 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.theme_group !== undefined){
let data25 = data.theme_group;
const _errs54 = errors;
if(errors === _errs54){
if(typeof data25 === "string"){
if(!pattern4.test(data25)){
validate22.errors = [{instancePath:instancePath+"/theme_group",schemaPath:"#/properties/theme_group/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/theme_group",schemaPath:"#/properties/theme_group/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs54 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.ops_isolation !== undefined){
let data26 = data.ops_isolation;
const _errs56 = errors;
if(errors === _errs56){
if(data26 && typeof data26 == "object" && !Array.isArray(data26)){
let missing3;
if(((data26.restricted_features === undefined) && (missing3 = "restricted_features")) || ((data26.required_role === undefined) && (missing3 = "required_role"))){
validate22.errors = [{instancePath:instancePath+"/ops_isolation",schemaPath:"#/properties/ops_isolation/required",keyword:"required",params:{missingProperty: missing3},message:"must have required property '"+missing3+"'"}];
return false;
}
else {
const _errs58 = errors;
for(const key3 in data26){
if(!((key3 === "restricted_features") || (key3 === "required_role"))){
validate22.errors = [{instancePath:instancePath+"/ops_isolation",schemaPath:"#/properties/ops_isolation/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key3},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs58 === errors){
if(data26.restricted_features !== undefined){
let data27 = data26.restricted_features;
const _errs59 = errors;
if(errors === _errs59){
if(Array.isArray(data27)){
if(data27.length < 1){
validate22.errors = [{instancePath:instancePath+"/ops_isolation/restricted_features",schemaPath:"#/properties/ops_isolation/properties/restricted_features/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"}];
return false;
}
else {
var valid9 = true;
const len4 = data27.length;
for(let i4=0; i4<len4; i4++){
let data28 = data27[i4];
const _errs61 = errors;
if(errors === _errs61){
if(typeof data28 === "string"){
if(!pattern4.test(data28)){
validate22.errors = [{instancePath:instancePath+"/ops_isolation/restricted_features/" + i4,schemaPath:"#/properties/ops_isolation/properties/restricted_features/items/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/ops_isolation/restricted_features/" + i4,schemaPath:"#/properties/ops_isolation/properties/restricted_features/items/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid9 = _errs61 === errors;
if(!valid9){
break;
}
}
}
}
else {
validate22.errors = [{instancePath:instancePath+"/ops_isolation/restricted_features",schemaPath:"#/properties/ops_isolation/properties/restricted_features/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid8 = _errs59 === errors;
}
else {
var valid8 = true;
}
if(valid8){
if(data26.required_role !== undefined){
let data29 = data26.required_role;
const _errs63 = errors;
if(errors === _errs63){
if(typeof data29 === "string"){
if(!pattern4.test(data29)){
validate22.errors = [{instancePath:instancePath+"/ops_isolation/required_role",schemaPath:"#/properties/ops_isolation/properties/required_role/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/ops_isolation/required_role",schemaPath:"#/properties/ops_isolation/properties/required_role/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid8 = _errs63 === errors;
}
else {
var valid8 = true;
}
}
}
}
}
else {
validate22.errors = [{instancePath:instancePath+"/ops_isolation",schemaPath:"#/properties/ops_isolation/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
var valid0 = _errs56 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.snapshot_meta !== undefined){
let data30 = data.snapshot_meta;
const _errs65 = errors;
if(errors === _errs65){
if(data30 && typeof data30 == "object" && !Array.isArray(data30)){
let missing4;
if(((((data30.captured_at === undefined) && (missing4 = "captured_at")) || ((data30.object_count === undefined) && (missing4 = "object_count"))) || ((data30.field_count === undefined) && (missing4 = "field_count"))) || ((data30.is_static === undefined) && (missing4 = "is_static"))){
validate22.errors = [{instancePath:instancePath+"/snapshot_meta",schemaPath:"#/properties/snapshot_meta/required",keyword:"required",params:{missingProperty: missing4},message:"must have required property '"+missing4+"'"}];
return false;
}
else {
const _errs67 = errors;
for(const key4 in data30){
if(!((((key4 === "captured_at") || (key4 === "object_count")) || (key4 === "field_count")) || (key4 === "is_static"))){
validate22.errors = [{instancePath:instancePath+"/snapshot_meta",schemaPath:"#/properties/snapshot_meta/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key4},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs67 === errors){
if(data30.captured_at !== undefined){
let data31 = data30.captured_at;
const _errs68 = errors;
if(errors === _errs68){
if(typeof data31 === "string"){
if(!pattern4.test(data31)){
validate22.errors = [{instancePath:instancePath+"/snapshot_meta/captured_at",schemaPath:"#/properties/snapshot_meta/properties/captured_at/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate22.errors = [{instancePath:instancePath+"/snapshot_meta/captured_at",schemaPath:"#/properties/snapshot_meta/properties/captured_at/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid10 = _errs68 === errors;
}
else {
var valid10 = true;
}
if(valid10){
if(data30.object_count !== undefined){
let data32 = data30.object_count;
const _errs70 = errors;
if(!(((typeof data32 == "number") && (!(data32 % 1) && !isNaN(data32))) && (isFinite(data32)))){
validate22.errors = [{instancePath:instancePath+"/snapshot_meta/object_count",schemaPath:"#/properties/snapshot_meta/properties/object_count/type",keyword:"type",params:{type: "integer"},message:"must be integer"}];
return false;
}
var valid10 = _errs70 === errors;
}
else {
var valid10 = true;
}
if(valid10){
if(data30.field_count !== undefined){
let data33 = data30.field_count;
const _errs72 = errors;
if(!(((typeof data33 == "number") && (!(data33 % 1) && !isNaN(data33))) && (isFinite(data33)))){
validate22.errors = [{instancePath:instancePath+"/snapshot_meta/field_count",schemaPath:"#/properties/snapshot_meta/properties/field_count/type",keyword:"type",params:{type: "integer"},message:"must be integer"}];
return false;
}
var valid10 = _errs72 === errors;
}
else {
var valid10 = true;
}
if(valid10){
if(data30.is_static !== undefined){
const _errs74 = errors;
if(typeof data30.is_static !== "boolean"){
validate22.errors = [{instancePath:instancePath+"/snapshot_meta/is_static",schemaPath:"#/properties/snapshot_meta/properties/is_static/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"}];
return false;
}
var valid10 = _errs74 === errors;
}
else {
var valid10 = true;
}
}
}
}
}
}
}
else {
validate22.errors = [{instancePath:instancePath+"/snapshot_meta",schemaPath:"#/properties/snapshot_meta/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
var valid0 = _errs65 === errors;
}
else {
var valid0 = true;
}
}
}
}
}
}
}
}
}
}
}
}
}
}
}
}
}
}
}
}
}
}
else {
validate22.errors = [{instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
validate22.errors = vErrors;
return errors === 0;
}
validate22.evaluated = {"props":true,"dynamicProps":false,"dynamicItems":false};


function validate21(data, {instancePath="", parentData, parentDataProperty, rootData=data, dynamicAnchors={}}={}){
let vErrors = null;
let errors = 0;
const evaluated0 = validate21.evaluated;
if(evaluated0.dynamicProps){
evaluated0.props = undefined;
}
if(evaluated0.dynamicItems){
evaluated0.items = undefined;
}
if(errors === 0){
if(data && typeof data == "object" && !Array.isArray(data)){
let missing0;
if((((((data.schema_version === undefined) && (missing0 = "schema_version")) || ((data.updated_at === undefined) && (missing0 = "updated_at"))) || ((data.tiers === undefined) && (missing0 = "tiers"))) || ((data.themes === undefined) && (missing0 = "themes"))) || ((data.entries === undefined) && (missing0 = "entries"))){
validate21.errors = [{instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: missing0},message:"must have required property '"+missing0+"'"}];
return false;
}
else {
const _errs1 = errors;
for(const key0 in data){
if(!(((((key0 === "schema_version") || (key0 === "updated_at")) || (key0 === "tiers")) || (key0 === "themes")) || (key0 === "entries"))){
validate21.errors = [{instancePath,schemaPath:"#/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key0},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs1 === errors){
if(data.schema_version !== undefined){
const _errs2 = errors;
if("2.0.0" !== data.schema_version){
validate21.errors = [{instancePath:instancePath+"/schema_version",schemaPath:"#/properties/schema_version/const",keyword:"const",params:{allowedValue: "2.0.0"},message:"must be equal to constant"}];
return false;
}
var valid0 = _errs2 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.updated_at !== undefined){
let data1 = data.updated_at;
const _errs3 = errors;
if(errors === _errs3){
if(typeof data1 === "string"){
if(!pattern4.test(data1)){
validate21.errors = [{instancePath:instancePath+"/updated_at",schemaPath:"#/properties/updated_at/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate21.errors = [{instancePath:instancePath+"/updated_at",schemaPath:"#/properties/updated_at/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid0 = _errs3 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.tiers !== undefined){
let data2 = data.tiers;
const _errs5 = errors;
if(errors === _errs5){
if(Array.isArray(data2)){
var valid1 = true;
const len0 = data2.length;
for(let i0=0; i0<len0; i0++){
let data3 = data2[i0];
const _errs7 = errors;
const _errs8 = errors;
if(errors === _errs8){
if(data3 && typeof data3 == "object" && !Array.isArray(data3)){
let missing1;
if(((((((data3.id === undefined) && (missing1 = "id")) || ((data3.label === undefined) && (missing1 = "label"))) || ((data3.order === undefined) && (missing1 = "order"))) || ((data3.visible_roles === undefined) && (missing1 = "visible_roles"))) || ((data3.collapse_by_default === undefined) && (missing1 = "collapse_by_default"))) || ((data3.default_visible === undefined) && (missing1 = "default_visible"))){
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0,schemaPath:"#/$defs/Tier/required",keyword:"required",params:{missingProperty: missing1},message:"must have required property '"+missing1+"'"}];
return false;
}
else {
const _errs10 = errors;
for(const key1 in data3){
if(!((((((key1 === "id") || (key1 === "label")) || (key1 === "order")) || (key1 === "visible_roles")) || (key1 === "collapse_by_default")) || (key1 === "default_visible"))){
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0,schemaPath:"#/$defs/Tier/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key1},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs10 === errors){
if(data3.id !== undefined){
let data4 = data3.id;
const _errs11 = errors;
if(errors === _errs11){
if(typeof data4 === "string"){
if(!pattern4.test(data4)){
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/id",schemaPath:"#/$defs/Tier/properties/id/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/id",schemaPath:"#/$defs/Tier/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs11 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data3.label !== undefined){
let data5 = data3.label;
const _errs13 = errors;
if(errors === _errs13){
if(typeof data5 === "string"){
if(!pattern4.test(data5)){
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/label",schemaPath:"#/$defs/Tier/properties/label/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/label",schemaPath:"#/$defs/Tier/properties/label/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs13 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data3.order !== undefined){
let data6 = data3.order;
const _errs15 = errors;
if(!(((typeof data6 == "number") && (!(data6 % 1) && !isNaN(data6))) && (isFinite(data6)))){
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/order",schemaPath:"#/$defs/Tier/properties/order/type",keyword:"type",params:{type: "integer"},message:"must be integer"}];
return false;
}
var valid3 = _errs15 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data3.visible_roles !== undefined){
let data7 = data3.visible_roles;
const _errs17 = errors;
if(errors === _errs17){
if(Array.isArray(data7)){
if(data7.length < 1){
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/visible_roles",schemaPath:"#/$defs/Tier/properties/visible_roles/minItems",keyword:"minItems",params:{limit: 1},message:"must NOT have fewer than 1 items"}];
return false;
}
else {
var valid4 = true;
const len1 = data7.length;
for(let i1=0; i1<len1; i1++){
let data8 = data7[i1];
const _errs19 = errors;
if(errors === _errs19){
if(typeof data8 === "string"){
if(!pattern4.test(data8)){
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/visible_roles/" + i1,schemaPath:"#/$defs/Tier/properties/visible_roles/items/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/visible_roles/" + i1,schemaPath:"#/$defs/Tier/properties/visible_roles/items/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid4 = _errs19 === errors;
if(!valid4){
break;
}
}
}
}
else {
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/visible_roles",schemaPath:"#/$defs/Tier/properties/visible_roles/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid3 = _errs17 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data3.collapse_by_default !== undefined){
const _errs21 = errors;
if(typeof data3.collapse_by_default !== "boolean"){
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/collapse_by_default",schemaPath:"#/$defs/Tier/properties/collapse_by_default/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"}];
return false;
}
var valid3 = _errs21 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data3.default_visible !== undefined){
const _errs23 = errors;
if(typeof data3.default_visible !== "boolean"){
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0+"/default_visible",schemaPath:"#/$defs/Tier/properties/default_visible/type",keyword:"type",params:{type: "boolean"},message:"must be boolean"}];
return false;
}
var valid3 = _errs23 === errors;
}
else {
var valid3 = true;
}
}
}
}
}
}
}
}
}
else {
validate21.errors = [{instancePath:instancePath+"/tiers/" + i0,schemaPath:"#/$defs/Tier/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
var valid1 = _errs7 === errors;
if(!valid1){
break;
}
}
}
else {
validate21.errors = [{instancePath:instancePath+"/tiers",schemaPath:"#/properties/tiers/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid0 = _errs5 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.themes !== undefined){
let data11 = data.themes;
const _errs25 = errors;
if(errors === _errs25){
if(Array.isArray(data11)){
var valid5 = true;
const len2 = data11.length;
for(let i2=0; i2<len2; i2++){
let data12 = data11[i2];
const _errs27 = errors;
const _errs28 = errors;
if(errors === _errs28){
if(data12 && typeof data12 == "object" && !Array.isArray(data12)){
let missing2;
if((((data12.id === undefined) && (missing2 = "id")) || ((data12.label === undefined) && (missing2 = "label"))) || ((data12.description === undefined) && (missing2 = "description"))){
validate21.errors = [{instancePath:instancePath+"/themes/" + i2,schemaPath:"#/$defs/Theme/required",keyword:"required",params:{missingProperty: missing2},message:"must have required property '"+missing2+"'"}];
return false;
}
else {
const _errs30 = errors;
for(const key2 in data12){
if(!(((key2 === "id") || (key2 === "label")) || (key2 === "description"))){
validate21.errors = [{instancePath:instancePath+"/themes/" + i2,schemaPath:"#/$defs/Theme/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key2},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs30 === errors){
if(data12.id !== undefined){
let data13 = data12.id;
const _errs31 = errors;
if(errors === _errs31){
if(typeof data13 === "string"){
if(!pattern4.test(data13)){
validate21.errors = [{instancePath:instancePath+"/themes/" + i2+"/id",schemaPath:"#/$defs/Theme/properties/id/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate21.errors = [{instancePath:instancePath+"/themes/" + i2+"/id",schemaPath:"#/$defs/Theme/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid7 = _errs31 === errors;
}
else {
var valid7 = true;
}
if(valid7){
if(data12.label !== undefined){
let data14 = data12.label;
const _errs33 = errors;
if(errors === _errs33){
if(typeof data14 === "string"){
if(!pattern4.test(data14)){
validate21.errors = [{instancePath:instancePath+"/themes/" + i2+"/label",schemaPath:"#/$defs/Theme/properties/label/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate21.errors = [{instancePath:instancePath+"/themes/" + i2+"/label",schemaPath:"#/$defs/Theme/properties/label/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid7 = _errs33 === errors;
}
else {
var valid7 = true;
}
if(valid7){
if(data12.description !== undefined){
let data15 = data12.description;
const _errs35 = errors;
if(errors === _errs35){
if(typeof data15 === "string"){
if(!pattern4.test(data15)){
validate21.errors = [{instancePath:instancePath+"/themes/" + i2+"/description",schemaPath:"#/$defs/Theme/properties/description/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate21.errors = [{instancePath:instancePath+"/themes/" + i2+"/description",schemaPath:"#/$defs/Theme/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid7 = _errs35 === errors;
}
else {
var valid7 = true;
}
}
}
}
}
}
else {
validate21.errors = [{instancePath:instancePath+"/themes/" + i2,schemaPath:"#/$defs/Theme/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
var valid5 = _errs27 === errors;
if(!valid5){
break;
}
}
}
else {
validate21.errors = [{instancePath:instancePath+"/themes",schemaPath:"#/properties/themes/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid0 = _errs25 === errors;
}
else {
var valid0 = true;
}
if(valid0){
if(data.entries !== undefined){
let data16 = data.entries;
const _errs37 = errors;
if(errors === _errs37){
if(Array.isArray(data16)){
var valid8 = true;
const len3 = data16.length;
for(let i3=0; i3<len3; i3++){
const _errs39 = errors;
if(!(validate22(data16[i3], {instancePath:instancePath+"/entries/" + i3,parentData:data16,parentDataProperty:i3,rootData,dynamicAnchors}))){
vErrors = vErrors === null ? validate22.errors : vErrors.concat(validate22.errors);
errors = vErrors.length;
}
var valid8 = _errs39 === errors;
if(!valid8){
break;
}
}
}
else {
validate21.errors = [{instancePath:instancePath+"/entries",schemaPath:"#/properties/entries/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid0 = _errs37 === errors;
}
else {
var valid0 = true;
}
}
}
}
}
}
}
}
else {
validate21.errors = [{instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
validate21.errors = vErrors;
return errors === 0;
}
validate21.evaluated = {"props":true,"dynamicProps":false,"dynamicItems":false};


function validate20(data, {instancePath="", parentData, parentDataProperty, rootData=data, dynamicAnchors={}}={}){
let vErrors = null;
let errors = 0;
const evaluated0 = validate20.evaluated;
if(evaluated0.dynamicProps){
evaluated0.props = undefined;
}
if(evaluated0.dynamicItems){
evaluated0.items = undefined;
}
if(!(validate21(data, {instancePath,parentData,parentDataProperty,rootData,dynamicAnchors}))){
vErrors = vErrors === null ? validate21.errors : vErrors.concat(validate21.errors);
errors = vErrors.length;
}
validate20.errors = vErrors;
return errors === 0;
}
validate20.evaluated = {"props":true,"dynamicProps":false,"dynamicItems":false};

export const validateHealth = validate25;
const schema37 = {"$defs":{"Action":{"type":"object","properties":{"label":{"type":"string","pattern":"\\S"},"route":{"type":"string","pattern":"^/(?!/)"},"keywords":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1}},"required":["label","route","keywords"],"additionalProperties":false},"Tier":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"order":{"type":"integer"},"visible_roles":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"collapse_by_default":{"type":"boolean"},"default_visible":{"type":"boolean"}},"required":["id","label","order","visible_roles","collapse_by_default","default_visible"],"additionalProperties":false},"Theme":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"description":{"type":"string","pattern":"\\S"}},"required":["id","label","description"],"additionalProperties":false},"Entry":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"name":{"type":"string","pattern":"\\S"},"port":{"type":"integer","minimum":1,"maximum":65535},"category":{"type":"string","pattern":"\\S"},"path":{"type":"string","pattern":"\\S"},"access":{"enum":["host","portal","loopback","fixed"]},"icon":{"type":"string","pattern":"\\S"},"color":{"type":"string","pattern":"\\S"},"note":{"type":"string","pattern":"\\S"},"host":{"type":"string","pattern":"\\S"},"legacy_id":{"type":"string","pattern":"\\S"},"base_url":{"type":"string","pattern":"\\S"},"summary":{"type":"string","pattern":"\\S"},"tier":{"type":"string","pattern":"\\S"},"boundary":{"type":"object","properties":{"owns":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"not_owns":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1}},"required":["owns","not_owns"],"additionalProperties":false},"actions":{"type":"array","items":{"$ref":"#/$defs/Action"},"minItems":1},"theme_group":{"type":"string","pattern":"\\S"},"ops_isolation":{"type":"object","properties":{"restricted_features":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"required_role":{"type":"string","pattern":"\\S"}},"required":["restricted_features","required_role"],"additionalProperties":false},"snapshot_meta":{"type":"object","properties":{"captured_at":{"type":"string","pattern":"\\S"},"object_count":{"type":"integer"},"field_count":{"type":"integer"},"is_static":{"type":"boolean"}},"required":["captured_at","object_count","field_count","is_static"],"additionalProperties":false}},"required":["id","name","port","category","path","access","icon","color","legacy_id","base_url","summary","tier","boundary","actions"],"additionalProperties":false},"Catalog":{"type":"object","properties":{"schema_version":{"const":"2.0.0"},"updated_at":{"type":"string","pattern":"\\S"},"tiers":{"type":"array","items":{"$ref":"#/$defs/Tier"}},"themes":{"type":"array","items":{"$ref":"#/$defs/Theme"}},"entries":{"type":"array","items":{"$ref":"#/$defs/Entry"}}},"required":["schema_version","updated_at","tiers","themes","entries"],"additionalProperties":false},"Service":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"name":{"type":"string","pattern":"\\S"},"port":{"type":"integer","minimum":1,"maximum":65535},"category":{"type":"string","pattern":"\\S"},"path":{"type":"string","pattern":"\\S"},"access":{"enum":["host","portal","loopback","fixed"]},"icon":{"type":"string","pattern":"\\S"},"color":{"type":"string","pattern":"\\S"},"note":{"type":"string","pattern":"\\S"},"host":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"description":{"type":"string","pattern":"\\S"},"tags":{"type":"array","items":{"type":"string","pattern":"\\S"}}},"required":["id","name","port","category","path","access","icon","color","label","description","tags"],"additionalProperties":false},"Services":{"type":"object","properties":{"services":{"type":"array","items":{"$ref":"#/$defs/Service"}}},"required":["services"],"additionalProperties":false},"Health":{"type":"object","properties":{"status":{"const":"ok"},"service":{"const":"infomat-portal"},"version":{"type":"string","pattern":"\\S"}},"required":["status","service","version"],"additionalProperties":false},"Status":{"type":"object","properties":{"checkedAt":{"type":"string","pattern":"\\S"},"scope":{"const":"webpage"},"services":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"state":{"enum":["reachable","unreachable","unexpected"]},"httpStatus":{"type":"integer"},"durationMs":{"type":"number"}},"required":["id","state"],"additionalProperties":false}}},"required":["scope","services"],"additionalProperties":false},"Failure":{"type":"object","properties":{"error":{"type":"string","pattern":"\\S"}},"required":["error"],"additionalProperties":false}},"$ref":"#/$defs/Health"};
const schema38 = {"type":"object","properties":{"status":{"const":"ok"},"service":{"const":"infomat-portal"},"version":{"type":"string","pattern":"\\S"}},"required":["status","service","version"],"additionalProperties":false};

function validate25(data, {instancePath="", parentData, parentDataProperty, rootData=data, dynamicAnchors={}}={}){
let vErrors = null;
let errors = 0;
const evaluated0 = validate25.evaluated;
if(evaluated0.dynamicProps){
evaluated0.props = undefined;
}
if(evaluated0.dynamicItems){
evaluated0.items = undefined;
}
const _errs0 = errors;
if(errors === _errs0){
if(data && typeof data == "object" && !Array.isArray(data)){
let missing0;
if((((data.status === undefined) && (missing0 = "status")) || ((data.service === undefined) && (missing0 = "service"))) || ((data.version === undefined) && (missing0 = "version"))){
validate25.errors = [{instancePath,schemaPath:"#/$defs/Health/required",keyword:"required",params:{missingProperty: missing0},message:"must have required property '"+missing0+"'"}];
return false;
}
else {
const _errs2 = errors;
for(const key0 in data){
if(!(((key0 === "status") || (key0 === "service")) || (key0 === "version"))){
validate25.errors = [{instancePath,schemaPath:"#/$defs/Health/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key0},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs2 === errors){
if(data.status !== undefined){
const _errs3 = errors;
if("ok" !== data.status){
validate25.errors = [{instancePath:instancePath+"/status",schemaPath:"#/$defs/Health/properties/status/const",keyword:"const",params:{allowedValue: "ok"},message:"must be equal to constant"}];
return false;
}
var valid1 = _errs3 === errors;
}
else {
var valid1 = true;
}
if(valid1){
if(data.service !== undefined){
const _errs4 = errors;
if("infomat-portal" !== data.service){
validate25.errors = [{instancePath:instancePath+"/service",schemaPath:"#/$defs/Health/properties/service/const",keyword:"const",params:{allowedValue: "infomat-portal"},message:"must be equal to constant"}];
return false;
}
var valid1 = _errs4 === errors;
}
else {
var valid1 = true;
}
if(valid1){
if(data.version !== undefined){
let data2 = data.version;
const _errs5 = errors;
if(errors === _errs5){
if(typeof data2 === "string"){
if(!pattern4.test(data2)){
validate25.errors = [{instancePath:instancePath+"/version",schemaPath:"#/$defs/Health/properties/version/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate25.errors = [{instancePath:instancePath+"/version",schemaPath:"#/$defs/Health/properties/version/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid1 = _errs5 === errors;
}
else {
var valid1 = true;
}
}
}
}
}
}
else {
validate25.errors = [{instancePath,schemaPath:"#/$defs/Health/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
validate25.errors = vErrors;
return errors === 0;
}
validate25.evaluated = {"props":true,"dynamicProps":false,"dynamicItems":false};

export const validateStatus = validate26;
const schema39 = {"$defs":{"Action":{"type":"object","properties":{"label":{"type":"string","pattern":"\\S"},"route":{"type":"string","pattern":"^/(?!/)"},"keywords":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1}},"required":["label","route","keywords"],"additionalProperties":false},"Tier":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"order":{"type":"integer"},"visible_roles":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"collapse_by_default":{"type":"boolean"},"default_visible":{"type":"boolean"}},"required":["id","label","order","visible_roles","collapse_by_default","default_visible"],"additionalProperties":false},"Theme":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"description":{"type":"string","pattern":"\\S"}},"required":["id","label","description"],"additionalProperties":false},"Entry":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"name":{"type":"string","pattern":"\\S"},"port":{"type":"integer","minimum":1,"maximum":65535},"category":{"type":"string","pattern":"\\S"},"path":{"type":"string","pattern":"\\S"},"access":{"enum":["host","portal","loopback","fixed"]},"icon":{"type":"string","pattern":"\\S"},"color":{"type":"string","pattern":"\\S"},"note":{"type":"string","pattern":"\\S"},"host":{"type":"string","pattern":"\\S"},"legacy_id":{"type":"string","pattern":"\\S"},"base_url":{"type":"string","pattern":"\\S"},"summary":{"type":"string","pattern":"\\S"},"tier":{"type":"string","pattern":"\\S"},"boundary":{"type":"object","properties":{"owns":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"not_owns":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1}},"required":["owns","not_owns"],"additionalProperties":false},"actions":{"type":"array","items":{"$ref":"#/$defs/Action"},"minItems":1},"theme_group":{"type":"string","pattern":"\\S"},"ops_isolation":{"type":"object","properties":{"restricted_features":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"required_role":{"type":"string","pattern":"\\S"}},"required":["restricted_features","required_role"],"additionalProperties":false},"snapshot_meta":{"type":"object","properties":{"captured_at":{"type":"string","pattern":"\\S"},"object_count":{"type":"integer"},"field_count":{"type":"integer"},"is_static":{"type":"boolean"}},"required":["captured_at","object_count","field_count","is_static"],"additionalProperties":false}},"required":["id","name","port","category","path","access","icon","color","legacy_id","base_url","summary","tier","boundary","actions"],"additionalProperties":false},"Catalog":{"type":"object","properties":{"schema_version":{"const":"2.0.0"},"updated_at":{"type":"string","pattern":"\\S"},"tiers":{"type":"array","items":{"$ref":"#/$defs/Tier"}},"themes":{"type":"array","items":{"$ref":"#/$defs/Theme"}},"entries":{"type":"array","items":{"$ref":"#/$defs/Entry"}}},"required":["schema_version","updated_at","tiers","themes","entries"],"additionalProperties":false},"Service":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"name":{"type":"string","pattern":"\\S"},"port":{"type":"integer","minimum":1,"maximum":65535},"category":{"type":"string","pattern":"\\S"},"path":{"type":"string","pattern":"\\S"},"access":{"enum":["host","portal","loopback","fixed"]},"icon":{"type":"string","pattern":"\\S"},"color":{"type":"string","pattern":"\\S"},"note":{"type":"string","pattern":"\\S"},"host":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"description":{"type":"string","pattern":"\\S"},"tags":{"type":"array","items":{"type":"string","pattern":"\\S"}}},"required":["id","name","port","category","path","access","icon","color","label","description","tags"],"additionalProperties":false},"Services":{"type":"object","properties":{"services":{"type":"array","items":{"$ref":"#/$defs/Service"}}},"required":["services"],"additionalProperties":false},"Health":{"type":"object","properties":{"status":{"const":"ok"},"service":{"const":"infomat-portal"},"version":{"type":"string","pattern":"\\S"}},"required":["status","service","version"],"additionalProperties":false},"Status":{"type":"object","properties":{"checkedAt":{"type":"string","pattern":"\\S"},"scope":{"const":"webpage"},"services":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"state":{"enum":["reachable","unreachable","unexpected"]},"httpStatus":{"type":"integer"},"durationMs":{"type":"number"}},"required":["id","state"],"additionalProperties":false}}},"required":["scope","services"],"additionalProperties":false},"Failure":{"type":"object","properties":{"error":{"type":"string","pattern":"\\S"}},"required":["error"],"additionalProperties":false}},"$ref":"#/$defs/Status"};
const schema40 = {"type":"object","properties":{"checkedAt":{"type":"string","pattern":"\\S"},"scope":{"const":"webpage"},"services":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"state":{"enum":["reachable","unreachable","unexpected"]},"httpStatus":{"type":"integer"},"durationMs":{"type":"number"}},"required":["id","state"],"additionalProperties":false}}},"required":["scope","services"],"additionalProperties":false};

function validate26(data, {instancePath="", parentData, parentDataProperty, rootData=data, dynamicAnchors={}}={}){
let vErrors = null;
let errors = 0;
const evaluated0 = validate26.evaluated;
if(evaluated0.dynamicProps){
evaluated0.props = undefined;
}
if(evaluated0.dynamicItems){
evaluated0.items = undefined;
}
const _errs0 = errors;
if(errors === _errs0){
if(data && typeof data == "object" && !Array.isArray(data)){
let missing0;
if(((data.scope === undefined) && (missing0 = "scope")) || ((data.services === undefined) && (missing0 = "services"))){
validate26.errors = [{instancePath,schemaPath:"#/$defs/Status/required",keyword:"required",params:{missingProperty: missing0},message:"must have required property '"+missing0+"'"}];
return false;
}
else {
const _errs2 = errors;
for(const key0 in data){
if(!(((key0 === "checkedAt") || (key0 === "scope")) || (key0 === "services"))){
validate26.errors = [{instancePath,schemaPath:"#/$defs/Status/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key0},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs2 === errors){
if(data.checkedAt !== undefined){
let data0 = data.checkedAt;
const _errs3 = errors;
if(errors === _errs3){
if(typeof data0 === "string"){
if(!pattern4.test(data0)){
validate26.errors = [{instancePath:instancePath+"/checkedAt",schemaPath:"#/$defs/Status/properties/checkedAt/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate26.errors = [{instancePath:instancePath+"/checkedAt",schemaPath:"#/$defs/Status/properties/checkedAt/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid1 = _errs3 === errors;
}
else {
var valid1 = true;
}
if(valid1){
if(data.scope !== undefined){
const _errs5 = errors;
if("webpage" !== data.scope){
validate26.errors = [{instancePath:instancePath+"/scope",schemaPath:"#/$defs/Status/properties/scope/const",keyword:"const",params:{allowedValue: "webpage"},message:"must be equal to constant"}];
return false;
}
var valid1 = _errs5 === errors;
}
else {
var valid1 = true;
}
if(valid1){
if(data.services !== undefined){
let data2 = data.services;
const _errs6 = errors;
if(errors === _errs6){
if(Array.isArray(data2)){
var valid2 = true;
const len0 = data2.length;
for(let i0=0; i0<len0; i0++){
let data3 = data2[i0];
const _errs8 = errors;
if(errors === _errs8){
if(data3 && typeof data3 == "object" && !Array.isArray(data3)){
let missing1;
if(((data3.id === undefined) && (missing1 = "id")) || ((data3.state === undefined) && (missing1 = "state"))){
validate26.errors = [{instancePath:instancePath+"/services/" + i0,schemaPath:"#/$defs/Status/properties/services/items/required",keyword:"required",params:{missingProperty: missing1},message:"must have required property '"+missing1+"'"}];
return false;
}
else {
const _errs10 = errors;
for(const key1 in data3){
if(!((((key1 === "id") || (key1 === "state")) || (key1 === "httpStatus")) || (key1 === "durationMs"))){
validate26.errors = [{instancePath:instancePath+"/services/" + i0,schemaPath:"#/$defs/Status/properties/services/items/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key1},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs10 === errors){
if(data3.id !== undefined){
let data4 = data3.id;
const _errs11 = errors;
if(errors === _errs11){
if(typeof data4 === "string"){
if(!pattern4.test(data4)){
validate26.errors = [{instancePath:instancePath+"/services/" + i0+"/id",schemaPath:"#/$defs/Status/properties/services/items/properties/id/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate26.errors = [{instancePath:instancePath+"/services/" + i0+"/id",schemaPath:"#/$defs/Status/properties/services/items/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs11 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data3.state !== undefined){
let data5 = data3.state;
const _errs13 = errors;
if(!(((data5 === "reachable") || (data5 === "unreachable")) || (data5 === "unexpected"))){
validate26.errors = [{instancePath:instancePath+"/services/" + i0+"/state",schemaPath:"#/$defs/Status/properties/services/items/properties/state/enum",keyword:"enum",params:{allowedValues: schema40.properties.services.items.properties.state.enum},message:"must be equal to one of the allowed values"}];
return false;
}
var valid3 = _errs13 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data3.httpStatus !== undefined){
let data6 = data3.httpStatus;
const _errs14 = errors;
if(!(((typeof data6 == "number") && (!(data6 % 1) && !isNaN(data6))) && (isFinite(data6)))){
validate26.errors = [{instancePath:instancePath+"/services/" + i0+"/httpStatus",schemaPath:"#/$defs/Status/properties/services/items/properties/httpStatus/type",keyword:"type",params:{type: "integer"},message:"must be integer"}];
return false;
}
var valid3 = _errs14 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data3.durationMs !== undefined){
let data7 = data3.durationMs;
const _errs16 = errors;
if(!((typeof data7 == "number") && (isFinite(data7)))){
validate26.errors = [{instancePath:instancePath+"/services/" + i0+"/durationMs",schemaPath:"#/$defs/Status/properties/services/items/properties/durationMs/type",keyword:"type",params:{type: "number"},message:"must be number"}];
return false;
}
var valid3 = _errs16 === errors;
}
else {
var valid3 = true;
}
}
}
}
}
}
}
else {
validate26.errors = [{instancePath:instancePath+"/services/" + i0,schemaPath:"#/$defs/Status/properties/services/items/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
var valid2 = _errs8 === errors;
if(!valid2){
break;
}
}
}
else {
validate26.errors = [{instancePath:instancePath+"/services",schemaPath:"#/$defs/Status/properties/services/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid1 = _errs6 === errors;
}
else {
var valid1 = true;
}
}
}
}
}
}
else {
validate26.errors = [{instancePath,schemaPath:"#/$defs/Status/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
validate26.errors = vErrors;
return errors === 0;
}
validate26.evaluated = {"props":true,"dynamicProps":false,"dynamicItems":false};

export const validateServices = validate27;
const schema41 = {"$defs":{"Action":{"type":"object","properties":{"label":{"type":"string","pattern":"\\S"},"route":{"type":"string","pattern":"^/(?!/)"},"keywords":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1}},"required":["label","route","keywords"],"additionalProperties":false},"Tier":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"order":{"type":"integer"},"visible_roles":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"collapse_by_default":{"type":"boolean"},"default_visible":{"type":"boolean"}},"required":["id","label","order","visible_roles","collapse_by_default","default_visible"],"additionalProperties":false},"Theme":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"description":{"type":"string","pattern":"\\S"}},"required":["id","label","description"],"additionalProperties":false},"Entry":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"name":{"type":"string","pattern":"\\S"},"port":{"type":"integer","minimum":1,"maximum":65535},"category":{"type":"string","pattern":"\\S"},"path":{"type":"string","pattern":"\\S"},"access":{"enum":["host","portal","loopback","fixed"]},"icon":{"type":"string","pattern":"\\S"},"color":{"type":"string","pattern":"\\S"},"note":{"type":"string","pattern":"\\S"},"host":{"type":"string","pattern":"\\S"},"legacy_id":{"type":"string","pattern":"\\S"},"base_url":{"type":"string","pattern":"\\S"},"summary":{"type":"string","pattern":"\\S"},"tier":{"type":"string","pattern":"\\S"},"boundary":{"type":"object","properties":{"owns":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"not_owns":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1}},"required":["owns","not_owns"],"additionalProperties":false},"actions":{"type":"array","items":{"$ref":"#/$defs/Action"},"minItems":1},"theme_group":{"type":"string","pattern":"\\S"},"ops_isolation":{"type":"object","properties":{"restricted_features":{"type":"array","items":{"type":"string","pattern":"\\S"},"minItems":1},"required_role":{"type":"string","pattern":"\\S"}},"required":["restricted_features","required_role"],"additionalProperties":false},"snapshot_meta":{"type":"object","properties":{"captured_at":{"type":"string","pattern":"\\S"},"object_count":{"type":"integer"},"field_count":{"type":"integer"},"is_static":{"type":"boolean"}},"required":["captured_at","object_count","field_count","is_static"],"additionalProperties":false}},"required":["id","name","port","category","path","access","icon","color","legacy_id","base_url","summary","tier","boundary","actions"],"additionalProperties":false},"Catalog":{"type":"object","properties":{"schema_version":{"const":"2.0.0"},"updated_at":{"type":"string","pattern":"\\S"},"tiers":{"type":"array","items":{"$ref":"#/$defs/Tier"}},"themes":{"type":"array","items":{"$ref":"#/$defs/Theme"}},"entries":{"type":"array","items":{"$ref":"#/$defs/Entry"}}},"required":["schema_version","updated_at","tiers","themes","entries"],"additionalProperties":false},"Service":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"name":{"type":"string","pattern":"\\S"},"port":{"type":"integer","minimum":1,"maximum":65535},"category":{"type":"string","pattern":"\\S"},"path":{"type":"string","pattern":"\\S"},"access":{"enum":["host","portal","loopback","fixed"]},"icon":{"type":"string","pattern":"\\S"},"color":{"type":"string","pattern":"\\S"},"note":{"type":"string","pattern":"\\S"},"host":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"description":{"type":"string","pattern":"\\S"},"tags":{"type":"array","items":{"type":"string","pattern":"\\S"}}},"required":["id","name","port","category","path","access","icon","color","label","description","tags"],"additionalProperties":false},"Services":{"type":"object","properties":{"services":{"type":"array","items":{"$ref":"#/$defs/Service"}}},"required":["services"],"additionalProperties":false},"Health":{"type":"object","properties":{"status":{"const":"ok"},"service":{"const":"infomat-portal"},"version":{"type":"string","pattern":"\\S"}},"required":["status","service","version"],"additionalProperties":false},"Status":{"type":"object","properties":{"checkedAt":{"type":"string","pattern":"\\S"},"scope":{"const":"webpage"},"services":{"type":"array","items":{"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"state":{"enum":["reachable","unreachable","unexpected"]},"httpStatus":{"type":"integer"},"durationMs":{"type":"number"}},"required":["id","state"],"additionalProperties":false}}},"required":["scope","services"],"additionalProperties":false},"Failure":{"type":"object","properties":{"error":{"type":"string","pattern":"\\S"}},"required":["error"],"additionalProperties":false}},"$ref":"#/$defs/Services"};
const schema42 = {"type":"object","properties":{"services":{"type":"array","items":{"$ref":"#/$defs/Service"}}},"required":["services"],"additionalProperties":false};
const schema43 = {"type":"object","properties":{"id":{"type":"string","pattern":"\\S"},"name":{"type":"string","pattern":"\\S"},"port":{"type":"integer","minimum":1,"maximum":65535},"category":{"type":"string","pattern":"\\S"},"path":{"type":"string","pattern":"\\S"},"access":{"enum":["host","portal","loopback","fixed"]},"icon":{"type":"string","pattern":"\\S"},"color":{"type":"string","pattern":"\\S"},"note":{"type":"string","pattern":"\\S"},"host":{"type":"string","pattern":"\\S"},"label":{"type":"string","pattern":"\\S"},"description":{"type":"string","pattern":"\\S"},"tags":{"type":"array","items":{"type":"string","pattern":"\\S"}}},"required":["id","name","port","category","path","access","icon","color","label","description","tags"],"additionalProperties":false};

function validate28(data, {instancePath="", parentData, parentDataProperty, rootData=data, dynamicAnchors={}}={}){
let vErrors = null;
let errors = 0;
const evaluated0 = validate28.evaluated;
if(evaluated0.dynamicProps){
evaluated0.props = undefined;
}
if(evaluated0.dynamicItems){
evaluated0.items = undefined;
}
if(errors === 0){
if(data && typeof data == "object" && !Array.isArray(data)){
let missing0;
if((data.services === undefined) && (missing0 = "services")){
validate28.errors = [{instancePath,schemaPath:"#/required",keyword:"required",params:{missingProperty: missing0},message:"must have required property '"+missing0+"'"}];
return false;
}
else {
const _errs1 = errors;
for(const key0 in data){
if(!(key0 === "services")){
validate28.errors = [{instancePath,schemaPath:"#/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key0},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs1 === errors){
if(data.services !== undefined){
let data0 = data.services;
const _errs2 = errors;
if(errors === _errs2){
if(Array.isArray(data0)){
var valid1 = true;
const len0 = data0.length;
for(let i0=0; i0<len0; i0++){
let data1 = data0[i0];
const _errs4 = errors;
const _errs5 = errors;
if(errors === _errs5){
if(data1 && typeof data1 == "object" && !Array.isArray(data1)){
let missing1;
if((((((((((((data1.id === undefined) && (missing1 = "id")) || ((data1.name === undefined) && (missing1 = "name"))) || ((data1.port === undefined) && (missing1 = "port"))) || ((data1.category === undefined) && (missing1 = "category"))) || ((data1.path === undefined) && (missing1 = "path"))) || ((data1.access === undefined) && (missing1 = "access"))) || ((data1.icon === undefined) && (missing1 = "icon"))) || ((data1.color === undefined) && (missing1 = "color"))) || ((data1.label === undefined) && (missing1 = "label"))) || ((data1.description === undefined) && (missing1 = "description"))) || ((data1.tags === undefined) && (missing1 = "tags"))){
validate28.errors = [{instancePath:instancePath+"/services/" + i0,schemaPath:"#/$defs/Service/required",keyword:"required",params:{missingProperty: missing1},message:"must have required property '"+missing1+"'"}];
return false;
}
else {
const _errs7 = errors;
for(const key1 in data1){
if(!(func1.call(schema43.properties, key1))){
validate28.errors = [{instancePath:instancePath+"/services/" + i0,schemaPath:"#/$defs/Service/additionalProperties",keyword:"additionalProperties",params:{additionalProperty: key1},message:"must NOT have additional properties"}];
return false;
break;
}
}
if(_errs7 === errors){
if(data1.id !== undefined){
let data2 = data1.id;
const _errs8 = errors;
if(errors === _errs8){
if(typeof data2 === "string"){
if(!pattern4.test(data2)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/id",schemaPath:"#/$defs/Service/properties/id/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/id",schemaPath:"#/$defs/Service/properties/id/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs8 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.name !== undefined){
let data3 = data1.name;
const _errs10 = errors;
if(errors === _errs10){
if(typeof data3 === "string"){
if(!pattern4.test(data3)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/name",schemaPath:"#/$defs/Service/properties/name/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/name",schemaPath:"#/$defs/Service/properties/name/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs10 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.port !== undefined){
let data4 = data1.port;
const _errs12 = errors;
if(!(((typeof data4 == "number") && (!(data4 % 1) && !isNaN(data4))) && (isFinite(data4)))){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/port",schemaPath:"#/$defs/Service/properties/port/type",keyword:"type",params:{type: "integer"},message:"must be integer"}];
return false;
}
if(errors === _errs12){
if((typeof data4 == "number") && (isFinite(data4))){
if(data4 > 65535 || isNaN(data4)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/port",schemaPath:"#/$defs/Service/properties/port/maximum",keyword:"maximum",params:{comparison: "<=", limit: 65535},message:"must be <= 65535"}];
return false;
}
else {
if(data4 < 1 || isNaN(data4)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/port",schemaPath:"#/$defs/Service/properties/port/minimum",keyword:"minimum",params:{comparison: ">=", limit: 1},message:"must be >= 1"}];
return false;
}
}
}
}
var valid3 = _errs12 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.category !== undefined){
let data5 = data1.category;
const _errs14 = errors;
if(errors === _errs14){
if(typeof data5 === "string"){
if(!pattern4.test(data5)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/category",schemaPath:"#/$defs/Service/properties/category/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/category",schemaPath:"#/$defs/Service/properties/category/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs14 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.path !== undefined){
let data6 = data1.path;
const _errs16 = errors;
if(errors === _errs16){
if(typeof data6 === "string"){
if(!pattern4.test(data6)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/path",schemaPath:"#/$defs/Service/properties/path/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/path",schemaPath:"#/$defs/Service/properties/path/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs16 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.access !== undefined){
let data7 = data1.access;
const _errs18 = errors;
if(!((((data7 === "host") || (data7 === "portal")) || (data7 === "loopback")) || (data7 === "fixed"))){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/access",schemaPath:"#/$defs/Service/properties/access/enum",keyword:"enum",params:{allowedValues: schema43.properties.access.enum},message:"must be equal to one of the allowed values"}];
return false;
}
var valid3 = _errs18 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.icon !== undefined){
let data8 = data1.icon;
const _errs19 = errors;
if(errors === _errs19){
if(typeof data8 === "string"){
if(!pattern4.test(data8)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/icon",schemaPath:"#/$defs/Service/properties/icon/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/icon",schemaPath:"#/$defs/Service/properties/icon/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs19 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.color !== undefined){
let data9 = data1.color;
const _errs21 = errors;
if(errors === _errs21){
if(typeof data9 === "string"){
if(!pattern4.test(data9)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/color",schemaPath:"#/$defs/Service/properties/color/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/color",schemaPath:"#/$defs/Service/properties/color/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs21 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.note !== undefined){
let data10 = data1.note;
const _errs23 = errors;
if(errors === _errs23){
if(typeof data10 === "string"){
if(!pattern4.test(data10)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/note",schemaPath:"#/$defs/Service/properties/note/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/note",schemaPath:"#/$defs/Service/properties/note/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs23 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.host !== undefined){
let data11 = data1.host;
const _errs25 = errors;
if(errors === _errs25){
if(typeof data11 === "string"){
if(!pattern4.test(data11)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/host",schemaPath:"#/$defs/Service/properties/host/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/host",schemaPath:"#/$defs/Service/properties/host/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs25 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.label !== undefined){
let data12 = data1.label;
const _errs27 = errors;
if(errors === _errs27){
if(typeof data12 === "string"){
if(!pattern4.test(data12)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/label",schemaPath:"#/$defs/Service/properties/label/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/label",schemaPath:"#/$defs/Service/properties/label/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs27 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.description !== undefined){
let data13 = data1.description;
const _errs29 = errors;
if(errors === _errs29){
if(typeof data13 === "string"){
if(!pattern4.test(data13)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/description",schemaPath:"#/$defs/Service/properties/description/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/description",schemaPath:"#/$defs/Service/properties/description/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid3 = _errs29 === errors;
}
else {
var valid3 = true;
}
if(valid3){
if(data1.tags !== undefined){
let data14 = data1.tags;
const _errs31 = errors;
if(errors === _errs31){
if(Array.isArray(data14)){
var valid4 = true;
const len1 = data14.length;
for(let i1=0; i1<len1; i1++){
let data15 = data14[i1];
const _errs33 = errors;
if(errors === _errs33){
if(typeof data15 === "string"){
if(!pattern4.test(data15)){
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/tags/" + i1,schemaPath:"#/$defs/Service/properties/tags/items/pattern",keyword:"pattern",params:{pattern: "\\S"},message:"must match pattern \""+"\\S"+"\""}];
return false;
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/tags/" + i1,schemaPath:"#/$defs/Service/properties/tags/items/type",keyword:"type",params:{type: "string"},message:"must be string"}];
return false;
}
}
var valid4 = _errs33 === errors;
if(!valid4){
break;
}
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0+"/tags",schemaPath:"#/$defs/Service/properties/tags/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
var valid3 = _errs31 === errors;
}
else {
var valid3 = true;
}
}
}
}
}
}
}
}
}
}
}
}
}
}
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services/" + i0,schemaPath:"#/$defs/Service/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
var valid1 = _errs4 === errors;
if(!valid1){
break;
}
}
}
else {
validate28.errors = [{instancePath:instancePath+"/services",schemaPath:"#/properties/services/type",keyword:"type",params:{type: "array"},message:"must be array"}];
return false;
}
}
}
}
}
}
else {
validate28.errors = [{instancePath,schemaPath:"#/type",keyword:"type",params:{type: "object"},message:"must be object"}];
return false;
}
}
validate28.errors = vErrors;
return errors === 0;
}
validate28.evaluated = {"props":true,"dynamicProps":false,"dynamicItems":false};


function validate27(data, {instancePath="", parentData, parentDataProperty, rootData=data, dynamicAnchors={}}={}){
let vErrors = null;
let errors = 0;
const evaluated0 = validate27.evaluated;
if(evaluated0.dynamicProps){
evaluated0.props = undefined;
}
if(evaluated0.dynamicItems){
evaluated0.items = undefined;
}
if(!(validate28(data, {instancePath,parentData,parentDataProperty,rootData,dynamicAnchors}))){
vErrors = vErrors === null ? validate28.errors : vErrors.concat(validate28.errors);
errors = vErrors.length;
}
validate27.errors = vErrors;
return errors === 0;
}
validate27.evaluated = {"props":true,"dynamicProps":false,"dynamicItems":false};

export const validators={"/api/catalog":validateCatalog,"/api/health":validateHealth,"/api/status":validateStatus,"/api/services":validateServices};

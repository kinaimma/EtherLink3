package live

import "strings"

// SelScan (testing): every EntityClassDefinition with its record file, AttachDef type/subtype/size, tags, English
// name and geometry, for working out the Armory/Shipyard selection rules (selection.go).
func (s *Source) SelScan() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []map[string]any
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" {
			continue
		}
		f := s.DB.RecordFile(i)
		if !strings.Contains(f, "/scitem/") && !strings.Contains(f, "/scitem") {
			continue
		}
		r := s.DB.Record(i, 4)
		cs, _ := r["Components"].([]any)
		row := map[string]any{"class": strings.TrimPrefix(s.DB.RecordName(i), "EntityClassDefinition."), "file": f, "guid": r["_guid"]}
		for _, c := range cs {
			x := m(c)
			switch str(x["_type"]) {
			case "SAttachableComponentParams":
				ad := m(x["AttachDef"])
				row["type"], row["sub"], row["size"], row["tags"], row["req"] = ad["Type"], ad["SubType"], ad["Size"], ad["Tags"], ad["RequiredTags"]
				loc := m(ad["Localization"])
				row["nameKey"] = loc["Name"]
				row["name"] = s.Loc(strings.TrimPrefix(str(loc["Name"]), "@"))
				row["grade"] = ad["Grade"]
				row["maker"] = str(m(ad["Manufacturer"])["_name"])
			case "SGeometryResourceParams":
				row["geo"] = strings.ReplaceAll(str(m(m(m(x["Geometry"])["Geometry"])["Geometry"])["path"]), "\\", "/")
			}
		}
		out = append(out, row)
	}
	return out
}

// ShipScan (testing): every ship and vehicle record, whether the ship-list rule takes it, and the name it gives.
func (s *Source) ShipScan() []map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []map[string]any
	for i := range s.DB.Records {
		if s.DB.SName[s.DB.Records[i].Struct] != "EntityClassDefinition" {
			continue
		}
		f := s.DB.RecordFile(i)
		if !strings.Contains(f, "entities/spaceships/") && !strings.Contains(f, "entities/groundvehicles/") {
			continue
		}
		id := strings.TrimPrefix(s.DB.RecordName(i), "EntityClassDefinition.")
		r := s.DB.Record(i, 5)
		cs, _ := r["Components"].([]any)
		name, geo, oc := "", false, 0
		var top [][2]string
		for _, c := range cs {
			x := m(c)
			switch str(x["_type"]) {
			case "VehicleComponentParams":
				name = s.Loc(str(x["vehicleName"]))
				ocs, _ := x["objectContainers"].([]any)
				for _, o := range ocs {
					if fn := strings.ToLower(str(m(o)["fileName"])); fn != "" && !strings.Contains(fn, "lightgroup") {
						oc++
					}
				}
			case "SGeometryResourceParams":
				geo = true
			case "SEntityComponentDefaultLoadoutParams":
				es, _ := m(x["loadout"])["entries"].([]any)
				for _, e := range es {
					top = append(top, [2]string{str(m(e)["itemPortName"]), cls(m(e))})
				}
			}
		}
		out = append(out, map[string]any{"id": id, "file": f, "rec": reShipRec.MatchString(id), "variant": reVariant.FindString(id), "name": name, "short": shortName(name), "geo": geo, "oc": oc, "top": top})
	}
	return out
}

/**
 * Game modules loaded by every world room: one import per module file. Each file registers what it defines
 * (registerModule / registerHttpModule / registerEffect) when it is imported. Turn a module off per game with
 * config.modules.<name>.enabled = false. The offline twins are listed the same way in
 * Assets/MonsterTaming/Core/Modules/OfflineModuleList.cs.
 */
import "./kill-streak.js";
import "./missions.js";
import "./season.js";
import "./summon.js";
// Custom instant effects for skills (registerEffect).
import "./extra-effects.js";

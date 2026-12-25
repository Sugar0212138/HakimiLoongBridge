import {supervise} from "./workspace-jobs.mjs";
import {roomId} from "./collaboration-room.mjs";

await supervise(process.argv[2],roomId.parse(process.argv[3]));

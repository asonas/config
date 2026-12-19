import Foundation

@main
struct Tests {
    static func main() {
        var r = Router()
        let a = Pane(id:"a",session:"local",label:"one")
        let b = Pane(id:"b",session:"local",label:"one")
        let n = Pane(id:"n",session:"nas",label:"work",process:"zsh")
        let k = Pane(id:"k",session:"pc",label:"work",process:"pwsh.exe")
        r.observe(session:"local",blocks:["a"],initial:true)
        precondition(r.pending.isEmpty)
        r.observe(session:"local",blocks:["a","b"],initial:false)
        func choose(_ title: String, _ panes: [Pane], _ local: Bool = true) -> String? {
            r.candidate(window:title,panes:panes,localInput:local)
        }
        precondition(choose("zsh - one",[a]) == "a" && r.enter("a",current:"jp") == "jp") // background split
        precondition(choose("Settings",[b]) == nil)
        precondition(choose("zsh - one",[b]) == "b")
        precondition(r.enter("b",current:"jp") == Router.abc)
        r.observe(session:"local",blocks:["a","b"],initial:false)
        r.remember("a",source:"abc") // late notification during transition
        precondition(r.enter("a",current:Router.abc) == "jp")
        precondition(r.enter("b",current:"jp") == Router.abc)
        r.remember("b",source:"jp")
        r.leave()
        precondition(r.enter("b",current:Router.abc) == "jp")
        r.observe(session:"pc",blocks:["k"],initial:false)
        r.observe(session:"nas",blocks:["n"],initial:false)
        precondition(choose("pwsh ~ - work",[n,k]) == "k")
        precondition(choose("zsh ~ - work",[n,k]) == "n")
        precondition(choose("Codex - work",[n,k]) == nil)
        var shared = n
        shared.shared = true
        precondition(choose("zsh ~ - work",[shared,k],false) == nil)
        precondition(choose("zsh ~ - work",[shared,k]) == "n")
        var collision = k
        collision.process = "zsh"
        precondition(choose("zsh ~ - work",[n,collision]) == nil)
        r.close("pc")
        r.observe(session:"nas",blocks:[],initial:false)
        precondition(r.pending.isEmpty)
        func host(_ name:String,_ urls:[String]) -> [String:Any] {
            ["host":["label":name,"endpoints":urls]]
        }
        precondition(endpoints([]).isEmpty)
        let inventory = [host("nas",["ssh://nas","https://example.ts.net"]),
                         host("komachi",["http://komachi:7297"]),
                         host("unrelated",["https://other.example"])]
        precondition(endpoints(inventory) == ["https://example.ts.net","http://komachi:7297"])
        precondition(endpoints([host("nas",["ssh://nas","http://unexpected.example"])]).isEmpty)
        print("Router tests passed")
    }
}

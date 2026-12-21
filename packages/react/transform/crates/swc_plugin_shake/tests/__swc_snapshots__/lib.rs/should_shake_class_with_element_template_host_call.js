export class A extends Component {
    getTitle() {
        return "hi";
    }
    render() {
        return ReactLynxInternal.__etHost(_et_bundle, "_et_1", void 0, [
            1,
            this.getTitle()
        ]);
    }
}
export class B extends Component {
    getLabel() {
        return "plain";
    }
    render() {
        return ReactLynxInternal.__etPlainHost(_et_bundle, "_et_2", void 0, [
            this.getLabel()
        ]);
    }
}
